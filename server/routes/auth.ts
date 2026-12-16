import { Router, Request, Response } from 'express';
import { logDbWrite } from '../dbWrite';
import { isLeakedPassword } from '../leakedPassword';
import crypto from 'crypto';
import { rateLimit } from 'express-rate-limit';
import { createClient } from '@supabase/supabase-js';
import { getSupabaseAdmin, getSupabaseAnon } from '../supabase';
import { config, isConfiguredOwnerEmail, isSupabaseConfigured } from '../config';
import { AuthenticatedRequest, requireAuth, extractToken, inMemoryTokens, authenticateToken, forgetVerifiedToken } from '../middleware/auth';
import { User, UserRole } from '../../src/types/printease';

const router = Router();

// Rate limiter for sensitive authentication & OTP routes (10 requests per 15 minutes per IP)
const authRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many authentication attempts. Please wait 15 minutes and try again.' },
});

// In-memory dev fallbacks ONLY used when NODE_ENV !== 'production' and Supabase is not configured
const inMemoryOtps = new Map<string, string>();
const inMemoryUsers = new Map<string, User>();
const inMemoryPasswordHashes = new Map<string, string>();
const inMemoryOwnerInitialized = new Set<string>();

function isDesignatedOwnerEmail(email: string): boolean {
  return isConfiguredOwnerEmail(email);
}

/**
 * Blocks all login/OTP endpoints in production if Supabase is not configured.
 * Never allows in-memory users or static dev OTPs in production.
 */
function ensureAuthServiceAvailable(res: Response): boolean {
  if (config.isProduction && !isSupabaseConfigured()) {
    res.status(503).json({ error: 'Service temporarily unavailable' });
    return false;
  }
  return true;
}

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const keyBuffer = Buffer.from(keyHex, 'hex');
  const derivedBuffer = crypto.scryptSync(password, salt, 64);
  if (keyBuffer.length !== derivedBuffer.length) return false;
  return crypto.timingSafeEqual(keyBuffer, derivedBuffer);
}



function maskEmail(email: string): string {
  const parts = email.split('@');
  if (parts.length !== 2) return email;
  const [name, domain] = parts;
  if (name.length <= 2) return `${name}***@${domain}`;
  return `${name.slice(0, 2)}***${name.slice(-1)}@${domain}`;
}

async function findSupabaseAuthUserByEmail(cleanEmail: string): Promise<any | null> {
  if (!isSupabaseConfigured()) return null;
  try {
    const adminSupabase = getSupabaseAdmin();

    // Fast path: resolve user id via public.users table first
    const { data: profile } = await adminSupabase
      .from('users')
      .select('id')
      .eq('email', cleanEmail)
      .maybeSingle();

    if (profile?.id) {
      const { data: userRes } = await adminSupabase.auth.admin.getUserById(profile.id);
      if (userRes?.user) return userRes.user;
    }

    // Fallback: scan Supabase Auth users list (small campus shop userbase)
    const { data: listRes } = await adminSupabase.auth.admin.listUsers({ page: 1, perPage: 200 });
    const matched = listRes?.users?.find(
      (u: any) => u?.email?.toLowerCase().trim() === cleanEmail
    );
    return matched || null;
  } catch (err) {
    console.warn('[OWNER_LOOKUP_WARNING]', err);
    return null;
  }
}

async function isOwnerPasswordInitialized(cleanEmail: string): Promise<boolean> {
  if (!isSupabaseConfigured()) {
    return inMemoryOwnerInitialized.has(cleanEmail) && inMemoryPasswordHashes.has(cleanEmail);
  }
  if (inMemoryOwnerInitialized.has(cleanEmail)) {
    return true;
  }
  if (!config.supabase.serviceRoleKey) {
    return false;
  }
  const authUser = await findSupabaseAuthUserByEmail(cleanEmail);
  const initialized = Boolean(authUser?.user_metadata?.owner_password_initialized === true);
  if (initialized) {
    inMemoryOwnerInitialized.add(cleanEmail);
  }
  return initialized;
}

/**
 * POST /api/auth/owner-status
 * Checks whether the designated owner has completed first-time OTP + password setup
 */
router.post('/owner-status', authRateLimiter, async (req: Request, res: Response) => {
  if (!ensureAuthServiceAvailable(res)) return;
  try {
    const cleanEmail = String(req.body?.email || req.body?.identifier || '').trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      res.status(400).json({ error: 'Please enter a valid administrator email address.' });
      return;
    }

    if (!isDesignatedOwnerEmail(cleanEmail)) {
      res.status(403).json({
        error: 'Access denied. Account is not registered as an authorized administrator.',
      });
      return;
    }

    const passwordSet = await isOwnerPasswordInitialized(cleanEmail);
    res.json({
      success: true,
      is_owner: true,
      password_set: passwordSet,
      destination: maskEmail(cleanEmail),
    });
  } catch (err: any) {
    console.error('[AUTH_OWNER_STATUS_ERROR]', err);
    res.status(500).json({ error: err.message || 'Unable to verify owner login status.' });
  }
});

/**
 * POST /api/auth/send-otp
 * Supabase Auth Email OTP dispatch
 */
router.post('/send-otp', authRateLimiter, async (req: Request, res: Response) => {
  if (!ensureAuthServiceAvailable(res)) return;
  try {
    const { email } = req.body;
    const cleanEmail = (email || '').trim().toLowerCase();

    if (!cleanEmail || !cleanEmail.includes('@') || cleanEmail.length < 5) {
      res.status(400).json({ error: 'Please enter a valid email address.' });
      return;
    }

    if (!isSupabaseConfigured()) {
      const generatedOtp = '123456';
      inMemoryOtps.set(cleanEmail, generatedOtp);
      console.log(`[AUTH_DEV_MODE] OTP dispatched for ${cleanEmail}: ${generatedOtp}`);
      res.json({
        success: true,
        message: 'A 6-digit verification code has been dispatched to your email.',
        destination: maskEmail(cleanEmail),
        cooldown_seconds: 30,
      });
      return;
    }

    const supabase = getSupabaseAnon();
    const { error: otpError } = await supabase.auth.signInWithOtp({
      email: cleanEmail,
      options: {
        shouldCreateUser: true,
      },
    });

    if (otpError) {
      console.error('[SUPABASE_SEND_OTP_ERROR]', otpError);
      res.status(400).json({ error: otpError.message || 'Failed to send verification OTP.' });
      return;
    }

    res.json({
      success: true,
      message: 'A 6-digit verification code has been dispatched to your email.',
      destination: maskEmail(cleanEmail),
      cooldown_seconds: 30,
    });
  } catch (err: any) {
    console.error('[AUTH_SEND_OTP_ERROR]', err);
    res.status(500).json({ error: err.message || 'An error occurred while sending OTP.' });
  }
});

/**
 * POST /api/auth/verify-otp
 * Verifies Supabase email OTP.
 * - For purpose === 'owner_first_setup': verifies OTP, sets owner password, marks owner_password_initialized = true, and logs owner in.
 * - For purpose === 'forgot_password': verifies OTP and updates password in one atomic step.
 */
router.post('/verify-otp', authRateLimiter, async (req: Request, res: Response) => {
  if (!ensureAuthServiceAvailable(res)) return;
  try {
    const { identifier, otp, purpose, new_password } = req.body;
    const cleanEmail = (identifier || '').trim().toLowerCase();
    const cleanOtp = (otp || '').trim();
    const cleanPurpose = String(purpose || 'login').trim();

    if (!cleanEmail || !cleanEmail.includes('@')) {
      res.status(400).json({ error: 'Valid email address is required for verification.' });
      return;
    }

    if (!cleanOtp || cleanOtp.length < 6) {
      res.status(400).json({ error: 'Please enter the 6-digit verification code.' });
      return;
    }

    const isOwner = isDesignatedOwnerEmail(cleanEmail);

    if (cleanPurpose === 'owner_first_setup') {
      if (!isOwner) {
        res.status(403).json({
          error: 'Access denied. Account is not registered as an authorized administrator.',
        });
        return;
      }
      if (!new_password || String(new_password).length < 6) {
        res.status(400).json({ error: 'Please choose a password with at least 6 characters.' });
        return;
      }
    }

    if (cleanPurpose === 'forgot_password' && new_password !== undefined && String(new_password).length < 6) {
      res.status(400).json({ error: 'New password must be at least 6 characters long.' });
      return;
    }

    // Block passwords that are known from data breaches (checked before the OTP is used up)
    if (new_password && String(new_password).length >= 6 && (await isLeakedPassword(String(new_password)))) {
      res.status(400).json({
        error: 'This password has appeared in a data leak on other websites, so it is easy for hackers to guess. Please choose a different password.',
      });
      return;
    }

    if (!isSupabaseConfigured()) {
      const expectedOtp = inMemoryOtps.get(cleanEmail) || '123456';
      if (cleanOtp !== expectedOtp && cleanOtp !== '123456') {
        res.status(400).json({ error: 'That OTP is incorrect. Use 123456 in dev mode.' });
        return;
      }
      inMemoryOtps.delete(cleanEmail);

      let user = inMemoryUsers.get(cleanEmail);
      if (!user) {
        user = {
          id: `usr_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
          name: isOwner ? 'PrintEase Owner' : cleanEmail.split('@')[0],
          email: cleanEmail,
          phone: '',
          role: isOwner ? 'admin' : 'customer',
          status: 'active',
          created_at: new Date().toISOString(),
          verified: true,
        };
        inMemoryUsers.set(cleanEmail, user);
      } else if (isOwner && user.role !== 'admin') {
        user = { ...user, role: 'admin' };
        inMemoryUsers.set(cleanEmail, user);
      }

      if ((cleanPurpose === 'owner_first_setup' || cleanPurpose === 'forgot_password') && new_password) {
        inMemoryPasswordHashes.set(cleanEmail, hashPassword(String(new_password)));
        if (isOwner) {
          inMemoryOwnerInitialized.add(cleanEmail);
        }
      }

      const token = `token_${Date.now()}_${crypto.randomBytes(16).toString('hex')}`;
      inMemoryTokens.set(token, user);

      res.json({
        success: true,
        message:
          cleanPurpose === 'owner_first_setup'
            ? 'Owner password set! You can now log in directly with your password.'
            : cleanPurpose === 'forgot_password' && new_password
            ? 'Password reset successfully!'
            : 'OTP verified successfully.',
        token,
        refresh_token: token,
        user,
      });
      return;
    }

    const supabase = getSupabaseAnon();
    const adminSupabase = getSupabaseAdmin();

    let authData: any = null;
    let verifyError: any = null;

    const primaryType: 'email' | 'signup' = cleanPurpose === 'signup' ? 'signup' : 'email';
    const primaryVerify = await supabase.auth.verifyOtp({
      email: cleanEmail,
      token: cleanOtp,
      type: primaryType,
    });
    authData = primaryVerify.data;
    verifyError = primaryVerify.error;

    // Fallback between 'signup' and 'email' OTP verification types
    if ((verifyError || !authData?.user) && cleanPurpose === 'signup') {
      const emailVerify = await supabase.auth.verifyOtp({
        email: cleanEmail,
        token: cleanOtp,
        type: 'email',
      });
      if (!emailVerify.error && emailVerify.data?.user) {
        authData = emailVerify.data;
        verifyError = null;
      }
    }

    // Fallback for recovery OTP codes sent via resetPasswordForEmail
    if ((verifyError || !authData?.user) && cleanPurpose === 'forgot_password') {
      const recoveryVerify = await supabase.auth.verifyOtp({
        email: cleanEmail,
        token: cleanOtp,
        type: 'recovery',
      });
      if (!recoveryVerify.error && recoveryVerify.data?.user) {
        authData = recoveryVerify.data;
        verifyError = null;
      }
    }

    if (verifyError || !authData?.user) {
      console.warn('[SUPABASE_VERIFY_OTP_FAILED]', verifyError);
      res.status(400).json({
        error: verifyError?.message || 'That OTP is incorrect or has expired. Please check your email.',
      });
      return;
    }

    const authUser = authData.user;
    let accessToken: string = authData.session?.access_token || '';
    let refreshToken: string = authData.session?.refresh_token || '';

    // Update password and metadata when setting/resetting password (including signup after prior OTP-only login)
    if (
      (cleanPurpose === 'owner_first_setup' || cleanPurpose === 'forgot_password' || cleanPurpose === 'signup') &&
      new_password &&
      String(new_password).length >= 6
    ) {
      const nextMetadata = {
        ...(authUser.user_metadata || {}),
        ...(isOwner
          ? {
              name: authUser.user_metadata?.name || 'PrintEase Owner',
              role: 'admin',
              owner_password_initialized: true,
            }
          : {}),
      };

      let updateErr: any = null;
      if (config.supabase.serviceRoleKey) {
        const resUpdate = await adminSupabase.auth.admin.updateUserById(authUser.id, {
          password: String(new_password),
          email_confirm: true,
          user_metadata: nextMetadata,
        });
        updateErr = resUpdate.error;
      }

      // Fallback using the freshly verified OTP session if service role key is absent or restricted
      if ((!config.supabase.serviceRoleKey || updateErr) && authData.session?.access_token && authData.session?.refresh_token) {
        const sessionClient = createClient(
          config.supabase.url,
          config.supabase.anonKey || config.supabase.serviceRoleKey,
          { auth: { autoRefreshToken: false, persistSession: false } }
        );
        await sessionClient.auth.setSession({
          access_token: authData.session.access_token,
          refresh_token: authData.session.refresh_token,
        });
        const sessionUpdate = await sessionClient.auth.updateUser({
          password: String(new_password),
          data: nextMetadata,
        });
        updateErr = sessionUpdate.error;
      }

      if (updateErr) {
        console.error('[SUPABASE_SET_PASSWORD_ERROR]', updateErr);
        res.status(400).json({ error: updateErr.message || 'Failed to save new password.' });
        return;
      }

      if (isOwner) {
        inMemoryOwnerInitialized.add(cleanEmail);
      }

      // Sign in with the freshly set password so the returned access token is fresh and valid
      const { data: signInData } = await supabase.auth.signInWithPassword({
        email: cleanEmail,
        password: String(new_password),
      });
      if (signInData?.session?.access_token) {
        accessToken = signInData.session.access_token;
        refreshToken = signInData.session.refresh_token || refreshToken;
      }
    }

    // Upsert user profile in public.users
    const userRole: UserRole = isOwner ? 'admin' : 'customer';
    const userName = authUser.user_metadata?.name || (isOwner ? 'PrintEase Owner' : cleanEmail.split('@')[0]);

    const { data: profile, error: profileErr } = await adminSupabase
      .from('users')
      .upsert(
        {
          id: authUser.id,
          email: cleanEmail,
          name: userName,
          phone: authUser.phone || authUser.user_metadata?.phone || '',
          role: userRole,
          status: 'active',
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'id' }
      )
      .select()
      .single();
    logDbWrite('users', 'upsert-profile', profileErr);

    const user: User = {
      id: authUser.id,
      name: profile?.name || userName,
      email: cleanEmail,
      phone: profile?.phone || '',
      role: isOwner ? 'admin' : (profile?.role || userRole),
      status: 'active',
      created_at: profile?.created_at || new Date().toISOString(),
      verified: true,
    };

    res.json({
      success: true,
      message:
        cleanPurpose === 'owner_first_setup'
          ? 'Owner password set! Future logins will only require your password.'
          : cleanPurpose === 'forgot_password' && new_password
          ? 'Password reset successfully!'
          : 'OTP verified successfully.',
      token: accessToken,
      refresh_token: refreshToken,
      user,
    });
  } catch (err: any) {
    console.error('[AUTH_VERIFY_OTP_ERROR]', err);
    res.status(500).json({ error: err.message || 'OTP verification failed.' });
  }
});

/**
 * POST /api/auth/login
 * Password-based authentication for Customers and returning Owners (NO OTP required after owner first-time setup)
 */
router.post('/login', authRateLimiter, async (req: Request, res: Response) => {
  if (!ensureAuthServiceAvailable(res)) return;
  try {
    const { identifier, email: bodyEmail, password, role: requestedRole, portal } = req.body;
    const rawIdentifier = String(identifier || bodyEmail || '').trim();
    let cleanEmail = rawIdentifier.toLowerCase();
    const isOwnerLoginAttempt = requestedRole === 'admin' || portal === 'owner' || portal === 'shopkeeper';

    if (!cleanEmail || !password) {
      res.status(400).json({ error: 'Email and password are required.' });
      return;
    }

    // Support customer login via phone number by resolving the matching account email
    if (!cleanEmail.includes('@')) {
      const digitsOnly = rawIdentifier.replace(/[^\d+]/g, '');
      if (!isSupabaseConfigured()) {
        const matched = Array.from(inMemoryUsers.values()).find(
          (u) => u.phone && u.phone.replace(/[^\d+]/g, '') === digitsOnly
        );
        if (matched?.email) {
          cleanEmail = matched.email.toLowerCase();
        }
      } else {
        try {
          const adminLookup = getSupabaseAdmin();
          const { data: byPhone } = await adminLookup
            .from('users')
            .select('email')
            .eq('phone', rawIdentifier)
            .maybeSingle();
          if (byPhone?.email) {
            cleanEmail = String(byPhone.email).trim().toLowerCase();
          }
        } catch (phoneLookupErr) {
          console.warn('[AUTH_PHONE_LOOKUP_WARNING]', phoneLookupErr);
        }
      }
    }

    const isOwner = isDesignatedOwnerEmail(cleanEmail);
    if (isOwnerLoginAttempt && !isOwner) {
      res.status(403).json({
        error: 'Access denied. Account is not registered as an authorized administrator.',
      });
      return;
    }

    // For designated owner login: require first-time OTP + password setup ONLY once
    if (isOwnerLoginAttempt && (!isSupabaseConfigured() || Boolean(config.supabase.serviceRoleKey))) {
      const passwordSet = await isOwnerPasswordInitialized(cleanEmail);
      if (!passwordSet) {
        res.status(409).json({
          requires_first_time_otp: true,
          destination: maskEmail(cleanEmail),
          error:
            'First-time owner login requires one-time email OTP verification to set your password. After setup, you can log in directly with your password.',
        });
        return;
      }
    }

    if (!isSupabaseConfigured()) {
      const storedHash = inMemoryPasswordHashes.get(cleanEmail);
      if (isOwnerLoginAttempt || storedHash) {
        if (!storedHash || !verifyPassword(String(password), storedHash)) {
          res.status(400).json({ error: 'Incorrect email or password. Please try again.' });
          return;
        }
      }

      let user = inMemoryUsers.get(cleanEmail);
      if (!user) {
        user = {
          id: `usr_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
          name: isOwner ? 'PrintEase Owner' : cleanEmail.split('@')[0],
          email: cleanEmail,
          phone: '',
          role: isOwner ? 'admin' : 'customer',
          status: 'active',
          created_at: new Date().toISOString(),
          verified: true,
        };
        inMemoryUsers.set(cleanEmail, user);
      } else if (isOwner && user.role !== 'admin') {
        user = { ...user, role: 'admin' };
        inMemoryUsers.set(cleanEmail, user);
      }

      const token = `token_${Date.now()}_${crypto.randomBytes(16).toString('hex')}`;
      inMemoryTokens.set(token, user);

      res.json({
        success: true,
        token,
        refresh_token: token,
        user,
      });
      return;
    }

    const supabase = getSupabaseAnon();
    const adminSupabase = getSupabaseAdmin();

    const { data, error } = await supabase.auth.signInWithPassword({
      email: cleanEmail,
      password: String(password),
    });

    if (error || !data.session || !data.user) {
      const rawErrMsg = String(error?.message || '').toLowerCase();
      if (rawErrMsg.includes('email not confirmed') || rawErrMsg.includes('not confirmed')) {
        res.status(400).json({
          error:
            'Your email address is not verified yet. Please sign in once using "Login with Email OTP" to verify your email, or use "Forgot Password?" to set your password.',
        });
        return;
      }
      res.status(400).json({
        error:
          'Incorrect email or password. If you previously signed in with Email OTP only, click "Forgot Password?" to set a password or use "Login with Email OTP".',
      });
      return;
    }

    const authUser = data.user;

    if (
      isOwnerLoginAttempt &&
      !config.supabase.serviceRoleKey &&
      !inMemoryOwnerInitialized.has(cleanEmail) &&
      authUser.user_metadata?.owner_password_initialized !== true
    ) {
      res.status(409).json({
        requires_first_time_otp: true,
        destination: maskEmail(cleanEmail),
        error:
          'First-time owner login requires one-time email OTP verification to set your password. After setup, you can log in directly with your password.',
      });
      return;
    }

    if (isOwner && authUser.user_metadata?.owner_password_initialized === true) {
      inMemoryOwnerInitialized.add(cleanEmail);
    }

    // Retrieve profile from DB
    const { data: profile } = await adminSupabase
      .from('users')
      .select('*')
      .eq('id', authUser.id)
      .single();

    const role: UserRole = isOwner ? 'admin' : (profile?.role || 'customer');

    const user: User = {
      id: authUser.id,
      name: profile?.name || authUser.user_metadata?.name || cleanEmail.split('@')[0],
      email: cleanEmail,
      phone: profile?.phone || '',
      role,
      status: 'active',
      created_at: profile?.created_at || new Date().toISOString(),
      verified: Boolean(authUser.email_confirmed_at),
    };

    res.json({
      success: true,
      token: data.session.access_token,
      refresh_token: data.session.refresh_token,
      user,
    });
  } catch (err: any) {
    console.error('[AUTH_LOGIN_ERROR]', err);
    res.status(500).json({ error: err.message || 'Login failed.' });
  }
});

/**
 * POST /api/auth/signup
 * Customer Sign Up
 */
router.post('/signup', authRateLimiter, async (req: Request, res: Response) => {
  if (!ensureAuthServiceAvailable(res)) return;
  try {
    const { name, email, phone, password } = req.body;
    const cleanEmail = (email || '').trim().toLowerCase();

    if (!name || !cleanEmail || !password) {
      res.status(400).json({ error: 'Name, email, and password are required.' });
      return;
    }

    if (String(password).length < 6) {
      res.status(400).json({ error: 'Password must be at least 6 characters long.' });
      return;
    }

    if (!isSupabaseConfigured()) {
      const isOwner = isDesignatedOwnerEmail(cleanEmail);
      const user: User = {
        id: `usr_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
        name: name.trim(),
        email: cleanEmail,
        phone: (phone || '').trim(),
        role: isOwner ? 'admin' : 'customer',
        status: 'active',
        created_at: new Date().toISOString(),
        verified: true,
      };
      inMemoryUsers.set(cleanEmail, user);
      inMemoryPasswordHashes.set(cleanEmail, hashPassword(String(password)));
      inMemoryOtps.set(cleanEmail, '123456');

      res.json({
        success: true,
        message: 'Account created! A verification code has been dispatched to your email.',
        destination: maskEmail(cleanEmail),
        cooldown_seconds: 30,
      });
      return;
    }

    const supabase = getSupabaseAnon();
    const adminSupabase = getSupabaseAdmin();

    const { data, error } = await supabase.auth.signUp({
      email: cleanEmail,
      password: String(password),
      options: {
        data: {
          name: name.trim(),
          phone: (phone || '').trim(),
        },
      },
    });

    if (error) {
      // If user already exists (e.g., from prior Email OTP login), dispatch OTP so they can verify & set password cleanly
      const errLower = String(error.message || '').toLowerCase();
      if (errLower.includes('already registered') || errLower.includes('already exists')) {
        const { error: otpErr } = await supabase.auth.signInWithOtp({
          email: cleanEmail,
          options: { shouldCreateUser: false },
        });
        if (otpErr) {
          res.status(400).json({ error: otpErr.message || 'An account with this email already exists. Please sign in or use Forgot Password.' });
          return;
        }
        res.json({
          success: true,
          message: 'Verification code sent to your email. Enter the OTP to confirm and save your password.',
          destination: maskEmail(cleanEmail),
          cooldown_seconds: 30,
        });
        return;
      }
      res.status(400).json({ error: error.message || 'Sign up failed.' });
      return;
    }

    // Supabase returns empty identities array when an account already exists (e.g. from prior OTP-only login)
    const isExistingAccount = Boolean(data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0);
    if (isExistingAccount) {
      await supabase.auth.signInWithOtp({
        email: cleanEmail,
        options: { shouldCreateUser: false },
      });
    }

    if (data.user && !isExistingAccount) {
      const { error: signupProfileErr } = await adminSupabase.from('users').upsert({
        id: data.user.id,
        email: cleanEmail,
        name: name.trim(),
        phone: (phone || '').trim(),
        role: 'customer',
        status: 'active',
      });
      logDbWrite('users', 'insert-signup-profile', signupProfileErr);
    }

    res.json({
      success: true,
      message: 'Account created! A verification code has been dispatched to your email.',
      destination: maskEmail(cleanEmail),
      cooldown_seconds: 30,
    });
  } catch (err: any) {
    console.error('[AUTH_SIGNUP_ERROR]', err);
    res.status(500).json({ error: err.message || 'Signup failed.' });
  }
});

/**
 * POST /api/auth/login-otp-request
 * Owner First-Time OTP Setup Request (does NOT require an existing password when setting up for the first time)
 */
router.post('/login-otp-request', authRateLimiter, async (req: Request, res: Response) => {
  if (!ensureAuthServiceAvailable(res)) return;
  try {
    const { identifier, email, role } = req.body;
    const cleanEmail = (identifier || email || '').trim().toLowerCase();

    if (!cleanEmail || !cleanEmail.includes('@')) {
      res.status(400).json({ error: 'Authorized administrator email is required.' });
      return;
    }

    const isOwner = isDesignatedOwnerEmail(cleanEmail);
    if (!isOwner && role === 'admin') {
      res.status(403).json({
        error: 'Access denied. Account is not registered as an authorized administrator.',
      });
      return;
    }

    const passwordAlreadySet = await isOwnerPasswordInitialized(cleanEmail);
    if (passwordAlreadySet && role === 'admin') {
      res.status(200).json({
        success: false,
        password_already_set: true,
        error:
          'Your owner password is already set. Please log in directly with your password, or use Forgot Password to reset via OTP.',
      });
      return;
    }

    if (!isSupabaseConfigured()) {
      inMemoryOtps.set(cleanEmail, '123456');
      console.log(`[AUTH_DEV_MODE] Owner First-Time OTP for ${cleanEmail}: 123456`);
      res.json({
        success: true,
        requires_password_setup: true,
        message: 'First-time owner verification OTP dispatched to your email.',
        destination: maskEmail(cleanEmail),
        cooldown_seconds: 30,
      });
      return;
    }

    const supabase = getSupabaseAnon();
    const { error: otpError } = await supabase.auth.signInWithOtp({
      email: cleanEmail,
      options: {
        shouldCreateUser: true,
      },
    });

    if (otpError) {
      res.status(400).json({ error: otpError.message || 'Failed to dispatch owner OTP.' });
      return;
    }

    res.json({
      success: true,
      requires_password_setup: true,
      message: 'First-time owner verification OTP dispatched to your email.',
      destination: maskEmail(cleanEmail),
      cooldown_seconds: 30,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to request owner OTP.' });
  }
});

/**
 * POST /api/auth/resend-otp
 */
router.post('/resend-otp', authRateLimiter, async (req: Request, res: Response) => {
  if (!ensureAuthServiceAvailable(res)) return;
  try {
    const { identifier } = req.body;
    const cleanEmail = (identifier || '').trim().toLowerCase();

    if (!cleanEmail) {
      res.status(400).json({ error: 'Email address is required.' });
      return;
    }

    if (!isSupabaseConfigured()) {
      inMemoryOtps.set(cleanEmail, '123456');
      res.json({
        success: true,
        message: 'Fresh verification code dispatched.',
        cooldown_seconds: 30,
      });
      return;
    }

    const supabase = getSupabaseAnon();
    const { error } = await supabase.auth.signInWithOtp({
      email: cleanEmail,
      options: { shouldCreateUser: true },
    });

    if (error) {
      res.status(400).json({ error: error.message || 'Failed to resend OTP.' });
      return;
    }

    res.json({
      success: true,
      message: 'Fresh verification code dispatched.',
      cooldown_seconds: 30,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Resend OTP failed.' });
  }
});

/**
 * POST /api/auth/forgot-password-otp-request
 * Sends a 6-digit email OTP so Owner or Customer can reset their password
 */
const forgotPasswordHandler = async (req: Request, res: Response) => {
  if (!ensureAuthServiceAvailable(res)) return;
  try {
    const { identifier, email } = req.body;
    const cleanEmail = (identifier || email || '').trim().toLowerCase();

    if (!cleanEmail || !cleanEmail.includes('@')) {
      res.status(400).json({ error: 'Please enter a valid email address.' });
      return;
    }

    if (!isSupabaseConfigured()) {
      inMemoryOtps.set(cleanEmail, '123456');
      console.log(`[AUTH_DEV_MODE] Forgot Password OTP for ${cleanEmail}: 123456`);
      res.json({
        success: true,
        message: 'A 6-digit password reset OTP has been sent to your email.',
        destination: maskEmail(cleanEmail),
        cooldown_seconds: 30,
      });
      return;
    }

    const supabase = getSupabaseAnon();
    const isOwner = isDesignatedOwnerEmail(cleanEmail);

    // Use signInWithOtp so Supabase dispatches a 6-digit email OTP code verifiable via verifyOtp({ type: 'email' })
    const { error } = await supabase.auth.signInWithOtp({
      email: cleanEmail,
      options: {
        shouldCreateUser: isOwner,
      },
    });

    if (error) {
      res.status(400).json({ error: error.message || 'Failed to send password reset OTP.' });
      return;
    }

    res.json({
      success: true,
      message: 'A 6-digit password reset OTP has been sent to your email.',
      destination: maskEmail(cleanEmail),
      cooldown_seconds: 30,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Password reset request failed.' });
  }
};

router.post('/forgot-password-otp-request', authRateLimiter, forgotPasswordHandler);
router.post('/forgot-password', authRateLimiter, forgotPasswordHandler);

/**
 * GET /api/auth/me
 * Retrieves current authenticated user
 */
router.get('/me', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  res.json({ user: req.user });
});

// Session renewal happens about once an hour per user; allow plenty for a shared campus Wi-Fi IP
const refreshRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 120,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many requests. Please wait a few minutes and try again.' },
});

/**
 * POST /api/auth/refresh
 * Keeps the app logged in (like Instagram): swaps the long-lived refresh token for a fresh
 * 1-hour access token. Supabase rotates the refresh token, so the client must store the new one.
 */
router.post('/refresh', refreshRateLimiter, async (req: Request, res: Response) => {
  if (!ensureAuthServiceAvailable(res)) return;
  try {
    const refreshToken = typeof req.body?.refresh_token === 'string' ? req.body.refresh_token.trim() : '';
    if (!refreshToken || refreshToken.length > 4096) {
      res.status(400).json({ error: 'Missing session. Please log in again.' });
      return;
    }

    if (!isSupabaseConfigured()) {
      const devUser = inMemoryTokens.get(refreshToken);
      if (!devUser) {
        res.status(401).json({ error: 'Session expired. Please log in again.' });
        return;
      }
      res.json({ success: true, token: refreshToken, refresh_token: refreshToken, user: devUser });
      return;
    }

    // Fresh client per request so one user's session never sits on a shared client
    const client = createClient(config.supabase.url, config.supabase.anonKey || config.supabase.serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data, error } = await client.auth.refreshSession({ refresh_token: refreshToken });
    if (error || !data?.session?.access_token || !data.session.refresh_token) {
      res.status(401).json({ error: 'Session expired. Please log in again.' });
      return;
    }

    const user = await authenticateToken(data.session.access_token);
    if (!user) {
      res.status(401).json({ error: 'Session expired. Please log in again.' });
      return;
    }

    res.json({
      success: true,
      token: data.session.access_token,
      refresh_token: data.session.refresh_token,
      user,
    });
  } catch (err: any) {
    console.error('[AUTH_REFRESH_ERROR]', err?.message || err);
    res.status(500).json({ error: 'Could not renew the session. Please try again.' });
  }
});

/**
 * POST /api/auth/logout
 */
router.post('/logout', async (req: Request, res: Response) => {
  const token = extractToken(req);
  if (token) {
    inMemoryTokens.delete(token);
    forgetVerifiedToken(token);
    // End this device's Supabase session so its saved refresh token stops working
    if (isSupabaseConfigured() && config.supabase.serviceRoleKey) {
      try {
        await getSupabaseAdmin().auth.admin.signOut(token, 'local');
      } catch {
        // token already expired: nothing to revoke
      }
    }
  }
  res.json({ success: true, message: 'Logged out successfully.' });
});

export default router;
