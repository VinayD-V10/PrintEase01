import React, { useEffect, useState } from 'react';
import { Smartphone, X } from 'lucide-react';

const DISMISS_KEY = 'printease_install_dismissed_at';
const DISMISS_DAYS = 14;

function isStandalone(): boolean {
  try {
    return (
      window.matchMedia?.('(display-mode: standalone)').matches || (window.navigator as any).standalone === true
    );
  } catch {
    return false;
  }
}

function recentlyDismissed(): boolean {
  try {
    const at = Number(localStorage.getItem(DISMISS_KEY) || 0);
    return at > 0 && Date.now() - at < DISMISS_DAYS * 86400_000;
  } catch {
    return false;
  }
}

/**
 * "Install PrintEase on your phone" — uses the browser's install prompt on Android/Chrome,
 * and shows the Share → Add to Home Screen steps on iPhone.
 */
export const InstallAppButton: React.FC = () => {
  const [prompt, setPrompt] = useState<any>(null);
  const [isIos, setIsIos] = useState(false);
  const [showIosHelp, setShowIosHelp] = useState(false);
  const [hidden, setHidden] = useState(true);

  useEffect(() => {
    if (isStandalone() || recentlyDismissed()) return;
    const ua = window.navigator.userAgent || '';
    const ios = /iphone|ipad|ipod/i.test(ua) && !/crios|fxios/i.test(ua);
    setIsIos(ios);
    if (ios) setHidden(false);
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setPrompt(e);
      setHidden(false);
    };
    const onInstalled = () => setHidden(true);
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  if (hidden) return null;

  const dismiss = () => {
    try {
      localStorage.setItem(DISMISS_KEY, String(Date.now()));
    } catch {
      // ignore
    }
    setHidden(true);
  };

  const install = async () => {
    if (prompt) {
      try {
        prompt.prompt();
        const choice = await prompt.userChoice;
        if (choice?.outcome === 'accepted') setHidden(true);
      } catch {
        // ignore
      }
      setPrompt(null);
    } else if (isIos) {
      setShowIosHelp((v) => !v);
    }
  };

  return (
    <div className="relative z-10 mt-5 flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={install}
          className="inline-flex items-center gap-2 rounded-xl bg-[#FFF5E1]/10 hover:bg-[#FFF5E1]/20 border border-[#C48B28]/50 px-3.5 py-2 text-xs font-bold text-[#FFF5E1] cursor-pointer"
        >
          <Smartphone className="w-4 h-4 text-[#C48B28]" /> Install PrintEase app on your phone
        </button>
        <button
          type="button"
          onClick={dismiss}
          aria-label="Hide install suggestion"
          className="p-2 rounded-lg text-[#FFF5E1]/60 hover:text-[#FFF5E1] cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
      {showIosHelp && (
        <p className="text-xs font-semibold text-[#FFF5E1]/85 max-w-md">
          On iPhone: tap the Share button (square with an arrow) at the bottom of Safari, then tap "Add to Home Screen".
        </p>
      )}
    </div>
  );
};
