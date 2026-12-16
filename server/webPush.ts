/**
 * Phone / desktop push notifications (Web Push), with no extra packages.
 *
 * - VAPID (RFC 8292): proves to Google/Apple/Mozilla push servers that the message comes from us.
 * - aes128gcm (RFC 8291 + RFC 8188): encrypts the message so only the user's device can read it.
 *
 * The VAPID key pair is created once and kept in the database table `app_secrets`
 * (locked: only the server's service role can read it), so it never has to be typed anywhere.
 */
import crypto from 'crypto';
import { config, isSupabaseConfigured } from './config';
import { getSupabaseAdmin } from './supabase';

// ---------------------------------------------------------------- helpers
const b64url = (buf: Buffer) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = (s: string) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
const hmac = (key: Buffer, data: Buffer) => crypto.createHmac('sha256', key).update(data).digest();

// ---------------------------------------------------------------- VAPID keys
interface VapidKeys {
  publicKey: string; // base64url, uncompressed P-256 point (65 bytes) — given to the browser
  privateJwk: crypto.JsonWebKey;
}

let vapidCache: VapidKeys | null = null;
let vapidLoading: Promise<VapidKeys> | null = null;

function generateVapidKeys(): VapidKeys {
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = privateKey.export({ format: 'jwk' }) as crypto.JsonWebKey;
  const pub = Buffer.concat([Buffer.from([4]), fromB64url(String(jwk.x)), fromB64url(String(jwk.y))]);
  return { publicKey: b64url(pub), privateJwk: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, d: jwk.d } };
}

function isValidVapid(v: any): v is VapidKeys {
  return Boolean(v && typeof v.publicKey === 'string' && v.privateJwk?.d && v.privateJwk?.x && v.privateJwk?.y);
}

async function loadVapidKeys(): Promise<VapidKeys> {
  if (!isSupabaseConfigured()) return generateVapidKeys(); // local dev: new keys each run is fine

  const supabase = getSupabaseAdmin();
  const read = async () => {
    const { data } = await supabase.from('app_secrets').select('value').eq('name', 'vapid').maybeSingle();
    return isValidVapid(data?.value) ? (data!.value as VapidKeys) : null;
  };

  const existing = await read();
  if (existing) return existing;

  // First run ever: create the key pair. If two servers race, the first insert wins and both re-read it.
  const fresh = generateVapidKeys();
  await supabase.from('app_secrets').upsert({ name: 'vapid', value: fresh }, { onConflict: 'name', ignoreDuplicates: true });
  const saved = await read();
  if (!saved) throw new Error('Could not save push notification keys.');
  return saved;
}

export async function getVapidKeys(): Promise<VapidKeys> {
  if (vapidCache) return vapidCache;
  if (!vapidLoading) {
    vapidLoading = loadVapidKeys()
      .then((k) => (vapidCache = k))
      .finally(() => {
        vapidLoading = null;
      });
  }
  return vapidLoading;
}

function vapidSubject(): string {
  return config.ownerEmail ? `mailto:${config.ownerEmail}` : config.frontendUrl || 'https://printease01.vercel.app';
}

export function createVapidJwt(audience: string, keys: VapidKeys, nowSec = Math.floor(Date.now() / 1000)): string {
  const header = b64url(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const body = b64url(Buffer.from(JSON.stringify({ aud: audience, exp: nowSec + 12 * 3600, sub: vapidSubject() })));
  const key = crypto.createPrivateKey({ key: keys.privateJwk as any, format: 'jwk' });
  const sig = crypto.sign('sha256', Buffer.from(`${header}.${body}`), { key, dsaEncoding: 'ieee-p1363' });
  return `${header}.${body}.${b64url(sig)}`;
}

// ---------------------------------------------------------------- encryption (aes128gcm)
export interface PushSubscriptionKeys {
  endpoint: string;
  p256dh: string; // base64url
  auth: string; // base64url
}

export function encryptPayload(
  sub: Pick<PushSubscriptionKeys, 'p256dh' | 'auth'>,
  payload: Buffer,
  testOverrides?: { salt?: Buffer; serverPrivateKey?: Buffer },
): Buffer {
  const uaPublic = fromB64url(sub.p256dh);
  const authSecret = fromB64url(sub.auth);
  if (uaPublic.length !== 65 || authSecret.length < 16) throw new Error('Bad subscription keys');

  const ecdh = crypto.createECDH('prime256v1');
  if (testOverrides?.serverPrivateKey) ecdh.setPrivateKey(testOverrides.serverPrivateKey);
  else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const ecdhSecret = ecdh.computeSecret(uaPublic);

  // RFC 8291 section 3.4
  const prkKey = hmac(authSecret, ecdhSecret);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic, Buffer.from([1])]);
  const ikm = hmac(prkKey, keyInfo);

  const salt = testOverrides?.salt || crypto.randomBytes(16);
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12);

  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const ciphertext = Buffer.concat([cipher.update(Buffer.concat([payload, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);

  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, ciphertext]);
}

// ---------------------------------------------------------------- sending
export interface PushMessage {
  title: string;
  body: string;
  url?: string;
  tag?: string;
}

/** Sends one push. Returns the push server's HTTP status (404/410 = subscription is gone). */
export async function sendWebPush(sub: PushSubscriptionKeys, message: PushMessage): Promise<number> {
  const keys = await getVapidKeys();
  const audience = new URL(sub.endpoint).origin;
  const body = encryptPayload(sub, Buffer.from(JSON.stringify(message), 'utf8'));

  const res = await fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      Authorization: `vapid t=${createVapidJwt(audience, keys)}, k=${keys.publicKey}`,
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: String(24 * 3600),
      Urgency: 'high',
      ...(message.tag ? { Topic: message.tag.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) || 'printease' } : {}),
    },
    body: new Uint8Array(body),
    signal: AbortSignal.timeout(15000),
  });
  return res.status;
}
