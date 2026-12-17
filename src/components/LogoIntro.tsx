import { useEffect, useRef, useState } from 'react';
import { Printer, IndianRupee, PackageCheck } from 'lucide-react';

/** Total length of the intro. Tap anywhere to skip. */
export const INTRO_MS = 10000;
const EXIT_MS = 450;

const PLAYED_KEY = 'printease_intro_played';

/** True when the intro has not played yet in this app session (it plays again when the app is reopened). */
export function introNotPlayedThisSession(): boolean {
  try {
    return sessionStorage.getItem(PLAYED_KEY) !== '1';
  } catch {
    return true;
  }
}

function markIntroPlayed() {
  try {
    sessionStorage.setItem(PLAYED_KEY, '1');
  } catch {}
}

function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

// Gold sparkles that drift in towards the logo (fixed positions so every play looks the same)
const SPARKS = [
  [-170, -210, 0.0, 5], [150, -230, 0.15, 4], [210, -60, 0.3, 6], [190, 150, 0.1, 4],
  [60, 240, 0.25, 5], [-90, 230, 0.05, 4], [-220, 90, 0.2, 6], [-230, -70, 0.35, 4],
  [-40, -260, 0.4, 3], [250, 40, 0.45, 3], [120, -150, 0.5, 3], [-140, 150, 0.55, 3],
];

const WORD = 'PrintEase';

/** PrintEase animated logo intro, shown full-screen over the app. */
export function LogoIntro({ onDone }: { onDone: () => void }) {
  const [exiting, setExiting] = useState(false);
  const doneRef = useRef(false);
  const reduced = prefersReducedMotion();
  const total = reduced ? 1400 : INTRO_MS;

  const finish = () => {
    if (doneRef.current) return;
    doneRef.current = true;
    markIntroPlayed();
    setExiting(true);
    window.setTimeout(onDone, EXIT_MS);
  };

  useEffect(() => {
    const t = window.setTimeout(finish, total - EXIT_MS);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'Enter' || e.key === ' ') finish();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener('keydown', onKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label="PrintEase. Tap to continue"
      onClick={finish}
      className={`pe-intro fixed inset-0 z-[300] flex flex-col items-center justify-center overflow-hidden select-none cursor-pointer ${
        exiting ? 'pe-intro-exit' : ''
      } ${reduced ? 'pe-intro-reduced' : ''}`}
      style={{ background: 'radial-gradient(120% 90% at 50% 40%, #4A3108 0%, #2A1A04 55%, #170E02 100%)' }}
    >
      {/* soft gold glow behind the logo */}
      <div className="pe-intro-glow absolute w-[520px] h-[520px] rounded-full pointer-events-none" />

      {/* sparkles */}
      <div className="absolute left-1/2 top-[42%] pointer-events-none" aria-hidden="true">
        {SPARKS.map(([x, y, d, s], i) => (
          <span
            key={i}
            className="pe-intro-spark absolute rounded-full"
            style={
              {
                width: s,
                height: s,
                '--sx': `${x}px`,
                '--sy': `${y}px`,
                animationDelay: `${d}s`,
              } as React.CSSProperties
            }
          />
        ))}
      </div>

      <div className="pe-intro-stage relative flex flex-col items-center">
        {/* Animated logo */}
        <div className="pe-intro-badge relative w-[132px] h-[132px] sm:w-[156px] sm:h-[156px]">
          <svg viewBox="0 0 512 512" className="w-full h-full overflow-visible" aria-hidden="true">
            <defs>
              <linearGradient id="pe-intro-bg" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0" stopColor="#5A3C0B" />
                <stop offset="1" stopColor="#2A1A04" />
              </linearGradient>
              <linearGradient id="pe-intro-gold" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0" stopColor="#F3D58A" />
                <stop offset="0.55" stopColor="#D9A441" />
                <stop offset="1" stopColor="#A9741D" />
              </linearGradient>
              <linearGradient id="pe-intro-shine" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0" stopColor="#FFF5E1" stopOpacity="0" />
                <stop offset="0.5" stopColor="#FFF5E1" stopOpacity="0.55" />
                <stop offset="1" stopColor="#FFF5E1" stopOpacity="0" />
              </linearGradient>
              <clipPath id="pe-intro-clip">
                <rect width="512" height="512" rx="116" />
              </clipPath>
            </defs>

            <rect width="512" height="512" rx="116" fill="url(#pe-intro-bg)" stroke="#C48B28" strokeOpacity="0.35" strokeWidth="4" />

            <g clipPath="url(#pe-intro-clip)">
              <g className="pe-intro-page">
                <path d="M150 96H312L380 164V404Q380 420 364 420H150Q134 420 134 404V112Q134 96 150 96Z" fill="#FFF5E1" />
              </g>
              <path className="pe-intro-fold" d="M312 96V148Q312 164 328 164H380Z" fill="#E9D3A6" />
              <path
                className="pe-intro-p"
                d="M196 368V176H262A54 54 0 0 1 262 284H196"
                pathLength={1}
                fill="none"
                stroke="url(#pe-intro-gold)"
                strokeWidth="40"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <circle className="pe-intro-ripple" cx="322" cy="356" r="14" fill="none" stroke="#D9A441" strokeWidth="6" />
              <circle className="pe-intro-dot" cx="322" cy="356" r="14" fill="#C48B28" />
              <g transform="rotate(18 256 256)">
                <rect className="pe-intro-shine" x="-260" y="-80" width="140" height="680" fill="url(#pe-intro-shine)" />
              </g>
            </g>
          </svg>
        </div>

        {/* Wordmark */}
        <h1 className="mt-6 flex text-[40px] sm:text-[48px] font-extrabold tracking-tight leading-none" aria-label="PrintEase">
          {WORD.split('').map((ch, i) => (
            <span
              key={i}
              className={`pe-intro-letter inline-block ${i >= 5 ? 'text-[#D9A441]' : 'text-[#FFF5E1]'}`}
              style={{ animationDelay: `${5.3 + i * 0.07}s` }}
              aria-hidden="true"
            >
              {ch}
            </span>
          ))}
        </h1>

        {/* Tagline */}
        <div className="mt-5 flex items-center gap-2 text-[12px] sm:text-[13px] font-bold text-[#FFF5E1]/85">
          {[
            { icon: <Printer className="w-3.5 h-3.5" />, label: 'Print', delay: 6.6 },
            { icon: <IndianRupee className="w-3.5 h-3.5" />, label: 'Pay', delay: 7.0 },
            { icon: <PackageCheck className="w-3.5 h-3.5" />, label: 'Pick up', delay: 7.4 },
          ].map((c, i) => (
            <span key={c.label} className="flex items-center gap-2">
              {i > 0 && (
                <span className="pe-intro-chip w-1 h-1 rounded-full bg-[#C48B28]" style={{ animationDelay: `${c.delay - 0.1}s` }} />
              )}
              <span
                className="pe-intro-chip flex items-center gap-1.5 rounded-full border border-[#C48B28]/40 bg-[#C48B28]/10 px-3 py-1.5"
                style={{ animationDelay: `${c.delay}s` }}
              >
                <span className="text-[#D9A441]">{c.icon}</span>
                {c.label}
              </span>
            </span>
          ))}
        </div>

        <p className="pe-intro-campus mt-4 text-[11px] font-semibold tracking-[0.2em] uppercase text-[#FFF5E1]/45">
          GM University campus
        </p>
      </div>

      {/* progress line */}
      <div className="absolute bottom-[calc(env(safe-area-inset-bottom,0px)+56px)] w-40 h-[3px] rounded-full bg-[#FFF5E1]/10 overflow-hidden">
        <div className="pe-intro-progress h-full rounded-full bg-gradient-to-r from-[#A9741D] via-[#F3D58A] to-[#C48B28]" style={{ animationDuration: `${total - EXIT_MS}ms` }} />
      </div>
      <p className="pe-intro-skip absolute bottom-[calc(env(safe-area-inset-bottom,0px)+24px)] text-[11px] font-semibold text-[#FFF5E1]/40">
        Tap anywhere to continue
      </p>
    </div>
  );
}
