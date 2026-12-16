import { useEffect, useState } from 'react';
import { Bell, BellOff } from 'lucide-react';
import { enablePush, getPushState, turnOffPush, PushState } from '../utils/push';

interface Props {
  isOwner: boolean;
}

/** "Phone notifications" row with an on/off switch, for profile / account settings. */
export function NotificationToggle({ isOwner }: Props) {
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    getPushState().then((s) => alive && setState(s));
    return () => {
      alive = false;
    };
  }, []);

  const isOn = state === 'on';
  const canSwitch = state === 'on' || state === 'off';

  const toggle = async () => {
    if (!canSwitch || busy) return;
    setBusy(true);
    setError('');
    try {
      setState(isOn ? await turnOffPush() : await enablePush());
    } catch (e: any) {
      setError(e?.message || 'Could not change notifications. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const status =
    state === null
      ? 'Checking…'
      : state === 'on'
        ? isOwner
          ? 'On — alert for every new paid order'
          : 'On — alert when your prints are ready'
        : state === 'off'
          ? 'Off — no alerts on this device'
          : state === 'denied'
            ? 'Blocked — allow notifications for PrintEase in phone settings'
            : state === 'needs-install'
              ? 'iPhone: add PrintEase to Home Screen first, then open it from there'
              : 'Not supported on this browser';

  const Icon = isOn ? Bell : BellOff;

  return (
    <div className="flex items-center gap-3">
      <div
        className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 ${
          isOn ? 'bg-[#FFF5E1] border-[#C48B28]/40 text-[#C48B28]' : 'bg-slate-100 border-slate-200 text-slate-400'
        }`}
      >
        <Icon className="w-4 h-4" />
      </div>
      <div className="min-w-0 flex-1">
        <span className="block text-xs sm:text-sm font-bold text-slate-800">Notifications</span>
        <span className="block text-[11px] leading-snug text-slate-500 mt-0.5">{busy ? (isOn ? 'Turning off…' : 'Turning on…') : status}</span>
        {error && <span className="block text-[11px] font-semibold text-rose-600 mt-0.5">{error}</span>}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={isOn}
        aria-label="Notifications"
        onClick={toggle}
        disabled={!canSwitch || busy}
        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 ${
          isOn ? 'bg-[#C48B28]' : 'bg-slate-300'
        }`}
      >
        <span
          className={`inline-block h-5 w-5 rounded-full bg-white shadow transition-transform ${isOn ? 'translate-x-[22px]' : 'translate-x-0.5'}`}
        />
      </button>
    </div>
  );
}
