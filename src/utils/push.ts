// Phone / computer notifications (Web Push) — they appear like WhatsApp or Instagram
// notifications, even when PrintEase is closed.
import { apiFetch, getStoredToken } from '../config/api';
import { isInstalledApp } from './appInstallSession';

export type PushState = 'unsupported' | 'needs-install' | 'denied' | 'off' | 'on';

// Remembers that the person switched notifications OFF on this device, so login doesn't switch them back on.
const USER_OFF_KEY = 'printease_push_user_off';

export function isPushTurnedOffByUser(): boolean {
  try {
    return localStorage.getItem(USER_OFF_KEY) === '1';
  } catch {
    return false;
  }
}

function setTurnedOffByUser(off: boolean) {
  try {
    if (off) localStorage.setItem(USER_OFF_KEY, '1');
    else localStorage.removeItem(USER_OFF_KEY);
  } catch {}
}

export function isIOSDevice(): boolean {
  const ua = navigator.userAgent || '';
  return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && (navigator as any).maxTouchPoints > 1);
}

export function pushSupported(): boolean {
  return typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

function urlB64ToUint8Array(base64: string): Uint8Array {
  const padded = (base64 + '='.repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(padded);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function sameKey(a: ArrayBuffer | null | undefined, b: Uint8Array): boolean {
  if (!a) return false;
  const x = new Uint8Array(a);
  if (x.length !== b.length) return false;
  for (let i = 0; i < x.length; i++) if (x[i] !== b[i]) return false;
  return true;
}

function authHeaders(): Record<string, string> {
  const token = getStoredToken();
  return { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

async function getRegistration(): Promise<ServiceWorkerRegistration | undefined> {
  try {
    return await navigator.serviceWorker.getRegistration('/');
  } catch {
    return undefined;
  }
}

export async function getPushState(): Promise<PushState> {
  if (!pushSupported()) return isIOSDevice() && !isInstalledApp() ? 'needs-install' : 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  if (Notification.permission !== 'granted') return 'off';
  const reg = await getRegistration();
  const sub = await reg?.pushManager.getSubscription().catch(() => null);
  return sub ? 'on' : 'off';
}

/** Ask permission (only if not asked yet), subscribe this device and link it to the logged-in user. */
export async function enablePush(): Promise<PushState> {
  if (!pushSupported()) return getPushState();

  let permission = Notification.permission;
  if (permission === 'default') permission = await Notification.requestPermission();
  if (permission === 'denied') return 'denied';
  if (permission !== 'granted') return 'off';
  setTurnedOffByUser(false);

  const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  await navigator.serviceWorker.ready;

  const keyRes = await apiFetch('/api/push/public-key');
  if (!keyRes.ok) throw new Error('Notifications are not available right now.');
  const { publicKey } = await keyRes.json();
  const serverKey = urlB64ToUint8Array(String(publicKey || ''));

  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub.options?.applicationServerKey, serverKey)) {
    await sub.unsubscribe().catch(() => {});
    sub = null;
  }
  if (!sub) {
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: serverKey as BufferSource });
  }

  const saveRes = await apiFetch('/api/push/subscribe', {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ subscription: sub.toJSON() }),
  });
  if (!saveRes.ok) {
    const err = await saveRes.json().catch(() => ({} as any));
    throw new Error(err?.error || 'Could not turn on notifications.');
  }
  return 'on';
}

/** After login: if notifications were already allowed on this device, link them to this user (no popup). */
export async function syncPushAfterLogin(): Promise<void> {
  try {
    if (pushSupported() && Notification.permission === 'granted' && getStoredToken() && !isPushTurnedOffByUser()) await enablePush();
  } catch (e) {
    console.warn('[PUSH_SYNC]', e);
  }
}

/** Before logout: stop sending this user's notifications to this device. */
export async function disablePushForThisDevice(): Promise<void> {
  try {
    if (!pushSupported()) return;
    const reg = await getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    if (!sub) return;
    await apiFetch('/api/push/unsubscribe', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ endpoint: sub.endpoint }),
    }).catch(() => null);
    await sub.unsubscribe().catch(() => {});
  } catch (e) {
    console.warn('[PUSH_LOGOUT]', e);
  }
}

/** The person switched notifications OFF in settings. */
export async function turnOffPush(): Promise<PushState> {
  setTurnedOffByUser(true);
  await disablePushForThisDevice();
  return getPushState();
}
