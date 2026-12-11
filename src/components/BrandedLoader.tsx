import React from 'react';
import { Printer } from 'lucide-react';
import { SHOP_INFO } from '../config/shop';

interface BrandedLoaderProps {
  message?: string;
  fullScreen?: boolean;
}

export const BrandedLoader: React.FC<BrandedLoaderProps> = ({
  message = 'Loading...',
  fullScreen = false,
}) => {
  return (
    <div
      className={`${
        fullScreen ? 'min-h-dvh' : 'min-h-[45vh]'
      } w-full flex flex-col items-center justify-center bg-[#FFF5E1] px-6 py-12 text-center`}
      role="status"
      aria-live="polite"
    >
      <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-[#422C09] to-[#5A3C0B] flex items-center justify-center shadow-lg shadow-[#422C09]/25 mb-5">
        <Printer className="w-7 h-7 text-[#C48B28]" />
      </div>
      <h2 className="text-xl font-extrabold text-[#422C09] tracking-tight mb-1.5">
        {SHOP_INFO.name.slice(0, 5)}
        <span className="text-[#C48B28]">{SHOP_INFO.name.slice(5)}</span>
      </h2>
      <p className="text-sm font-semibold text-[#5A3C0B]">{message}</p>
      <div className="mt-5 w-36 h-1 bg-[#C48B28]/20 rounded-full overflow-hidden">
        <div className="w-1/2 h-full bg-[#C48B28] rounded-full animate-pulse" />
      </div>
    </div>
  );
};
