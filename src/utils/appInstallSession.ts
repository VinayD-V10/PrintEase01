// The installed app (home-screen app) shares saved data with the browser on the phone,
// and that data stays even after the app is uninstalled. Without this, a fresh install
// would find the old login and jump straight to the home page.
//
// Rule: the installed app only keeps a login that was made inside the installed app
// since it was last installed. A new install always starts at the login page.

const APP_LOGIN_FLAG = 'printease_app_login';

const SESSION_KEYS = [
  'printease_token',
  'printease_refresh_token',
  'printease_current_user',
  'printease_order_draft',
];

export function isInstalledApp(): boolean {
  try {
    return (
      window.matchMedia?.('(display-mode: standalone)').matches ||
      window.matchMedia?.('(display-mode: fullscreen)').matches ||
      window.matchMedia?.('(display-mode: minimal-ui)').matches ||
      (window.navigator as any).standalone === true
    );
  } catch {
    return false;
  }
}

function forgetAppLogin() {
  try {
    localStorage.removeItem(APP_LOGIN_FLAG);
  } catch {}
}

/** Run once before the app first renders. */
export function enforceFreshLoginForInstalledApp(): void {
  try {
    if (isInstalledApp()) {
      if (localStorage.getItem(APP_LOGIN_FLAG) !== '1') {
        for (const key of SESSION_KEYS) localStorage.removeItem(key);
      }
      return;
    }
    // In a normal browser tab. The browser only offers "install" when the app is NOT
    // installed, so either signal means the next app start is a fresh install.
    window.addEventListener('beforeinstallprompt', forgetAppLogin);
    window.addEventListener('appinstalled', forgetAppLogin);
  } catch {}
}

/** Call after a successful login. */
export function markAppLoggedIn(): void {
  if (!isInstalledApp()) return;
  try {
    localStorage.setItem(APP_LOGIN_FLAG, '1');
  } catch {}
}
