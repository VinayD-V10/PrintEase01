/**
 * Free leaked-password check (same data as Supabase's paid feature): HaveIBeenPwned's
 * "Pwned Passwords" range API. Only the first 5 characters of the password's SHA-1 hash
 * leave the server, so the password itself is never sent anywhere.
 */
import crypto from 'crypto';

export async function isLeakedPassword(password: string): Promise<boolean> {
  try {
    const sha1 = crypto.createHash('sha1').update(password, 'utf8').digest('hex').toUpperCase();
    const prefix = sha1.slice(0, 5);
    const suffix = sha1.slice(5);
    const res = await fetch(`https://api.pwnedpasswords.com/range/${prefix}`, {
      headers: { 'Add-Padding': 'true', 'User-Agent': 'PrintEase-password-check' },
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return false; // service down: never block a customer because of it
    const body = await res.text();
    for (const line of body.split('\n')) {
      const [hashSuffix, count] = line.trim().split(':');
      if (hashSuffix === suffix && Number(count) > 0) return true;
    }
    return false;
  } catch {
    return false;
  }
}
