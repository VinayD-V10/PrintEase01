import { ReactNode } from 'react';

export interface MeniscusNavItem {
  key: string;
  label: string;
  icon: ReactNode;
  onClick: () => void;
  /** Small extra shown on the icon (e.g. wallet balance). */
  badge?: ReactNode;
  ariaLabel?: string;
}

interface Props {
  items: MeniscusNavItem[];
  /** Index of the selected tab, or -1 for none (flat bar, no floating button). */
  activeIndex: number;
  ariaLabel: string;
  /** Visibility classes, e.g. "md:hidden". */
  className?: string;
}

const BAR = '#422C09';
const EDGE = 'rgba(196,139,40,0.35)';
const EASE = 'cubic-bezier(0.34, 1.3, 0.5, 1)'; // small overshoot = "liquid" feel

/**
 * Mobile bottom bar with a "meniscus": a smooth dip in the bar slides under the selected tab,
 * and the selected icon floats up in a gold circle.
 */
export function MeniscusNav({ items, activeIndex, ariaLabel, className = '' }: Props) {
  const n = items.length;
  const hasActive = activeIndex >= 0 && activeIndex < n;
  const centerPct = hasActive ? ((activeIndex + 0.5) / n) * 100 : 50;
  // The sliding background is twice the bar's width with the dip exactly in its middle.
  const shiftPct = hasActive ? (((activeIndex + 0.5) / n - 1) / 2) * 100 : -25;
  const active = hasActive ? items[activeIndex] : null;

  return (
    <nav
      aria-label={ariaLabel}
      className={`fixed bottom-0 inset-x-0 z-50 select-none ${className}`}
      style={{ filter: 'drop-shadow(0 -6px 14px rgba(66,44,9,0.22))' }}
    >
      <div className="relative min-h-[calc(var(--mobile-nav-height,64px)+env(safe-area-inset-bottom,0px))]">
        {/* Bar background with the sliding dip */}
        <div className="absolute inset-0 overflow-hidden pointer-events-none">
          {hasActive ? (
            <div
              className="absolute top-0 bottom-0 left-0 flex motion-reduce:transition-none"
              style={{ width: '200%', transform: `translateX(${shiftPct}%)`, transition: `transform 520ms ${EASE}` }}
            >
              <div className="flex-1" style={{ background: BAR, borderTop: `1px solid ${EDGE}` }} />
              <div className="w-[100px] shrink-0 flex flex-col">
                <svg width="100" height="40" viewBox="0 0 100 40" className="block shrink-0" aria-hidden="true">
                  <path
                    d="M0 0 H6 C14 0 17 3 20 9 C26 24 36 36 50 36 C64 36 74 24 80 9 C83 3 86 0 94 0 H100 V40 H0 Z"
                    fill={BAR}
                  />
                  <path
                    d="M0 0.5 H6 C14 0.5 17 3.5 20 9.5 C26 24.5 36 36.5 50 36.5 C64 36.5 74 24.5 80 9.5 C83 3.5 86 0.5 94 0.5 H100"
                    fill="none"
                    stroke={EDGE}
                    strokeWidth="1"
                  />
                </svg>
                <div className="flex-1" style={{ background: BAR }} />
              </div>
              <div className="flex-1" style={{ background: BAR, borderTop: `1px solid ${EDGE}` }} />
            </div>
          ) : (
            <div className="absolute inset-0" style={{ background: BAR, borderTop: `1px solid ${EDGE}` }} />
          )}
        </div>

        {/* Floating selected button */}
        {active && (
          <div
            className="absolute top-0 z-10 pointer-events-none motion-reduce:transition-none"
            style={{ left: `${centerPct}%`, transition: `left 520ms ${EASE}` }}
          >
            <div className="-translate-x-1/2 -mt-[22px]">
              <div
                key={active.key}
                className="meniscus-pop w-[52px] h-[52px] rounded-full bg-gradient-to-b from-[#D49A35] to-[#C48B28] text-[#FFF5E1] flex items-center justify-center shadow-[0_10px_20px_rgba(66,44,9,0.38)]"
              >
                <span className="relative [&_svg]:w-5 [&_svg]:h-5">
                  {active.icon}
                  {active.badge}
                </span>
              </div>
            </div>
          </div>
        )}

        {/* Tap targets */}
        <div className="relative z-20 flex items-stretch px-1 pb-[env(safe-area-inset-bottom,0px)] h-full min-h-[calc(var(--mobile-nav-height,64px)+env(safe-area-inset-bottom,0px))]">
          {items.map((item, i) => {
            const isActive = i === activeIndex;
            return (
              <button
                key={item.key}
                type="button"
                onClick={item.onClick}
                aria-label={item.ariaLabel || item.label}
                aria-current={isActive ? 'page' : undefined}
                className="flex-1 min-w-0 flex flex-col items-center justify-end pb-2 gap-1 cursor-pointer active:scale-95 transition-transform"
              >
                <span
                  className={`relative flex items-center justify-center h-6 transition-all duration-200 motion-reduce:transition-none ${
                    isActive ? 'opacity-0 -translate-y-3 scale-50' : 'opacity-100 text-[#FFF5E1]/70'
                  }`}
                >
                  <span className="[&_svg]:w-[18px] [&_svg]:h-[18px]">{item.icon}</span>
                  {!isActive && item.badge}
                </span>
                <span
                  className={`truncate max-w-full text-[10px] leading-none transition-colors duration-300 ${
                    isActive ? 'text-[#C48B28] font-black' : 'text-[#FFF5E1]/70 font-bold'
                  }`}
                >
                  {item.label}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </nav>
  );
}
