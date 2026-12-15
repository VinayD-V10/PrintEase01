import React, { useId } from 'react';

/** PrintEase logo: a page with a gold "P" (app icon, headers, receipts). Size it with className. */
export const BrandLogo: React.FC<{ className?: string; title?: string }> = ({ className = 'w-10 h-10', title }) => {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  return (
    <svg
      viewBox="0 0 512 512"
      className={className}
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      focusable="false"
    >
      <defs>
        <linearGradient id={`pe-bg-${uid}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#5A3C0B" />
          <stop offset="1" stopColor="#2A1A04" />
        </linearGradient>
        <linearGradient id={`pe-gold-${uid}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#F3D58A" />
          <stop offset="0.55" stopColor="#D9A441" />
          <stop offset="1" stopColor="#A9741D" />
        </linearGradient>
      </defs>
      <rect width="512" height="512" rx="116" fill={`url(#pe-bg-${uid})`} />
      <path d="M150 96H312L380 164V404Q380 420 364 420H150Q134 420 134 404V112Q134 96 150 96Z" fill="#FFF5E1" />
      <path d="M312 96V148Q312 164 328 164H380Z" fill="#E9D3A6" />
      <path
        d="M196 368V176H262A54 54 0 0 1 262 284H196"
        fill="none"
        stroke={`url(#pe-gold-${uid})`}
        strokeWidth="40"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="322" cy="356" r="14" fill="#C48B28" />
    </svg>
  );
};
