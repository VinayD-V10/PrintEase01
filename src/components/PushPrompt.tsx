import { useEffect, useState } from 'react';
import { Bell, BellOff, X, Smartphone } from 'lucide-react';
import { enablePush, getPushState, isPushTurnedOffByUser, PushState } from '../utils/push';

const DISMISS_KEY = 'printease_push_prompt_dismissed_at';
const DISMISS_DAYS = 7;

interface Props {
  isOwner: boolean;
  /** Show even if the card was closed before (used right after paying) */
  always?: boolean;
}

/** Card asking to turn on phone notifications. Hidden once they are on, or for 7 days after closing it. */
export function PushPrompt({ isOwner, always = false }: Props) {
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [justEnabled, setJustEnabled] = useState(false);
  const [hidden, setHidden] = useState(() => {
    if (always) return false;
    try {
      const at = Number(localStorage.getItem(DISMISS_KEY) || 0);
      if (isPushTurnedOffByUser()) return true; // switched off on purpose in settings: don't nag
      return at > 0 && Date.now() - at < DISMISS_DAYS * 86400000;
    } catch {
      return false;
    }
  });

  useEffect(() => {
    let alive = true;
    getPushState().then((s) => alive && setState(s));
    return () => {
      alive = false;
    };
  }, []);

  const dismiss = () => {
    try {
      localStorage.setItem(DISMISS_KEY, String(Date.now()));
    } catch {}
    setHidden(true);
  };

  const turnOn = async () => {
    setBusy(true);
    setError('');
    try {
      const next = await enablePush();
      setState(next);
      if (next === 'on') {
        setJustEnabled(true);
        setTimeout(() => setJustEnabled(false), 5000);
      }
    } catch (e: any) {
      setError(e?.message || 'Could not turn on notifications.');
    } finally {
      setBusy(false);
    }
  };

  if (justEnabled) {
    return (
      <div className="mb-4 flex items-center gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-800">
        <Bell className="h-5 w-5 shrink-0" />
        Notifications are on. You’ll get alerts on this device even when PrintEase is closed.
      </div>
    );
  }

  if (hidden || !state || state === 'on' || state === 'unsupported') return null;

  const text =
    state === 'needs-install'
      ? 'On iPhone, tap Share → “Add to Home Screen”, open PrintEase from there, then turn on notifications.'
      : state === 'denied'
        ? 'Notifications are blocked for PrintEase. Allow them in your phone or browser settings (Site settings → Notifications).'
        : isOwner
          ? 'Get a phone alert for every new paid order, even when the app is closed.'
          : 'Get a phone alert when your prints are ready for pickup, even when the app is closed.';

  const Icon = state === 'denied' ? BellOff : state === 'needs-install' ? Smartphone : Bell;

  return (
    <div className="mb-4 flex items-start gap-3 rounded-2xl border border-[#E8D3A8] bg-white px-4 py-3 shadow-sm">
      <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#FFF5E1] text-[#B07A1E]">
        <Icon className="h-5 w-5" />
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-bold text-[#422C09]">{state === 'denied' ? 'Notifications blocked' : 'Turn on notifications'}</p>
        <p className="mt-0.5 text-xs leading-relaxed text-[#7A5A22]">{text}</p>
        {error && <p className="mt-1 text-xs font-semibold text-red-600">{error}</p>}
        {state === 'off' && (
          <button
            type="button"
            onClick={turnOn}
            disabled={busy}
            className="mt-2 inline-flex items-center gap-1.5 rounded-xl bg-[#422C09] px-3.5 py-2 text-xs font-bold text-[#FFF5E1] transition hover:bg-[#5A3C0B] disabled:opacity-60"
          >
            <Bell className="h-3.5 w-3.5" />
            {busy ? 'Turning on…' : 'Turn on'}
          </button>
        )}
      </div>
      <button type="button" onClick={dismiss} aria-label="Close" className="rounded-lg p-1 text-[#B39A6B] hover:bg-[#FFF5E1] hover:text-[#5A3C0B]">
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
