import React, { useEffect, useState } from 'react';
import { Printer, Smartphone, CheckCircle2, ArrowRight } from 'lucide-react';

/** Link used in the "Download app" QR code: https://printease01.vercel.app/?install=1 */
export const INSTALL_PARAM = 'install';

type Platform = 'android' | 'ios' | 'other';

function detectPlatform(): Platform {
  const ua = (typeof navigator !== 'undefined' && navigator.userAgent) || '';
  if (/iphone|ipad|ipod/i.test(ua)) return 'ios';
  if (/android/i.test(ua)) return 'android';
  return 'other';
}

function isStandalone(): boolean {
  try {
    return window.matchMedia?.('(display-mode: standalone)').matches || (window.navigator as any).standalone === true;
  } catch {
    return false;
  }
}

/**
 * "Install PrintEase app" page opened from the download QR code.
 * Uses the browser's real install prompt when it is offered (Chrome / Edge on Android and desktop),
 * otherwise shows the 2-step manual way for that phone.
 */
export const InstallAppPage: React.FC<{ onContinue: () => void }> = ({ onContinue }) => {
  const [prompt, setPrompt] = useState<any>(null);
  const [installed, setInstalled] = useState<boolean>(() => (typeof window !== 'undefined' ? isStandalone() : false));
  const platform = detectPlatform();
  const isIosNotSafari = platform === 'ios' && /crios|fxios|edgios/i.test(navigator.userAgent || '');

  useEffect(() => {
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setPrompt(e);
    };
    const onInstalled = () => setInstalled(true);
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const install = async () => {
    if (!prompt) return;
    try {
      prompt.prompt();
      const choice = await prompt.userChoice;
      if (choice?.outcome === 'accepted') setInstalled(true);
    } catch {
      // ignore
    }
    setPrompt(null);
  };

  const step = (n: number, text: React.ReactNode) => (
    <li className="flex items-start gap-3">
      <span className="w-7 h-7 shrink-0 rounded-full bg-[#C48B28] text-[#FFF5E1] text-sm font-black flex items-center justify-center">
        {n}
      </span>
      <span className="text-sm font-semibold text-[#422C09] pt-1">{text}</span>
    </li>
  );

  return (
    <div className="min-h-dvh bg-[#FFF5E1] flex items-center justify-center p-5">
      <div className="w-full max-w-md bg-white rounded-3xl border border-[#C48B28]/30 shadow-lg p-6 sm:p-8 space-y-6">
        <div className="flex flex-col items-center text-center gap-3">
          <img src="/icon-192.png" alt="" width={80} height={80} className="w-20 h-20 rounded-2xl shadow-md" />
          <h1 className="text-2xl font-black text-[#422C09]">
            Print<span className="text-[#C48B28]">Ease</span> app
          </h1>
          <p className="text-sm text-slate-600">
            Upload, pay and track your prints from your home screen. Free, small, no Play Store needed.
          </p>
        </div>

        {installed ? (
          <div className="rounded-2xl bg-emerald-50 border border-emerald-200 p-4 flex items-center gap-3 text-emerald-800 font-bold text-sm">
            <CheckCircle2 className="w-5 h-5 shrink-0" /> PrintEase is installed. Open it from your home screen.
          </div>
        ) : prompt ? (
          <button
            type="button"
            onClick={install}
            className="w-full min-h-[56px] rounded-2xl bg-[#C48B28] hover:bg-[#A9741D] text-[#FFF5E1] text-base font-black flex items-center justify-center gap-2 cursor-pointer shadow-md"
          >
            <Smartphone className="w-5 h-5" /> Install PrintEase app
          </button>
        ) : (
          <div className="rounded-2xl bg-[#FFF5E1]/70 border border-[#C48B28]/30 p-4 space-y-3">
            <div className="text-xs font-black uppercase tracking-wider text-[#7a5a22]">How to install</div>
            {platform === 'ios' ? (
              isIosNotSafari ? (
                <ol className="space-y-3">
                  {step(1, 'Open this page in Safari (copy the link and paste it in Safari).')}
                  {step(2, <>Tap the <b>Share</b> button (square with an arrow), then <b>Add to Home Screen</b>.</>)}
                </ol>
              ) : (
                <ol className="space-y-3">
                  {step(1, <>Tap the <b>Share</b> button (square with an arrow) at the bottom of Safari.</>)}
                  {step(2, <>Scroll down and tap <b>Add to Home Screen</b>, then <b>Add</b>.</>)}
                </ol>
              )
            ) : (
              <ol className="space-y-3">
                {step(1, <>Tap the <b>⋮ menu</b> at the top right of Chrome.</>)}
                {step(2, <>Tap <b>Install app</b> (or <b>Add to Home screen</b>), then <b>Install</b>.</>)}
              </ol>
            )}
          </div>
        )}

        <button
          type="button"
          onClick={onContinue}
          className="w-full min-h-[48px] rounded-2xl border border-[#C48B28]/50 text-[#422C09] text-sm font-bold flex items-center justify-center gap-2 cursor-pointer hover:bg-[#FFF5E1]"
        >
          <Printer className="w-4 h-4 text-[#C48B28]" /> Continue to website <ArrowRight className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
};
