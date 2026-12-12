import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Calculator, Printer } from 'lucide-react';
import type { PricingSettings, PrintOptions } from '../types/printease';
import { apiFetch } from '../config/api';
import { SHOP_INFO } from '../config/shop';
import { DEFAULT_PRICING_SETTINGS, calculateOrderPrice, validatePageRange } from '../utils/pricing';

interface Props {
  onBack: () => void;
}

const btn = (active: boolean) =>
  `min-h-[44px] px-3 py-2 rounded-xl border text-xs font-bold transition-all cursor-pointer ${
    active
      ? 'border-[#C48B28] bg-[#C48B28] text-[#FFF5E1] shadow-sm'
      : 'border-slate-300 bg-white text-[#422C09] hover:border-[#C48B28]'
  }`;

/** Public page (/price-calculator): check the cost before signing up. Uses the exact pricing the server charges. */
export const PriceCalculatorView: React.FC<Props> = ({ onBack }) => {
  const [pricing, setPricing] = useState<PricingSettings>(DEFAULT_PRICING_SETTINGS);
  const [pagesInput, setPagesInput] = useState('10');
  const [pageMode, setPageMode] = useState<'all' | 'custom'>('all');
  const [options, setOptions] = useState<PrintOptions>({
    paper_size: 'A4',
    color_type: 'BW',
    side_type: 'SINGLE',
    copies: 1,
    orientation: 'PORTRAIT',
    binding_type: 'NONE',
    lamination: false,
    urgency: 'NORMAL',
    collection_type: 'PICKUP',
    custom_color_pages: '',
    page_range: '',
    pages_per_sheet: 1,
  });

  useEffect(() => {
    apiFetch('/api/pricing')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d?.pricing && setPricing({ ...DEFAULT_PRICING_SETTINGS, ...d.pricing }))
      .catch(() => {});
  }, []);

  const pages = Math.min(2000, Math.max(1, Math.floor(Number(pagesInput) || 1)));
  const rangeError = pageMode === 'custom' ? validatePageRange(pages, options.page_range) : null;
  const colorError =
    options.color_type === 'MIXED'
      ? validatePageRange(pages, options.custom_color_pages) ||
        (!(options.custom_color_pages || '').trim() ? 'Type the colour pages, e.g. 1, 5-6' : null)
      : null;

  const b = useMemo(
    () =>
      calculateOrderPrice(
        pages,
        { ...options, page_range: pageMode === 'custom' ? options.page_range : '' },
        pricing
      ),
    [pages, options, pageMode, pricing]
  );

  const set = (patch: Partial<PrintOptions>) => setOptions((o) => ({ ...o, ...patch }));

  return (
    <div className="min-h-dvh bg-[#FFF5E1] text-[#422C09] antialiased">
      <header className="sticky top-0 z-30 bg-[#422C09] text-[#FFF5E1] border-b border-[#C48B28]/30 shadow-md">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[#FFF5E1] flex items-center justify-center">
              <Printer className="w-5 h-5 text-[#5A3C0B]" />
            </div>
            <span className="text-base font-black">
              Print<span className="text-[#EBC176]">Ease</span> Price Calculator
            </span>
          </div>
          <button
            type="button"
            onClick={onBack}
            className="flex items-center gap-1.5 text-xs font-bold bg-white/10 hover:bg-white/20 px-3 py-2 rounded-xl cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" /> Back
          </button>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-4 sm:px-6 py-6 sm:py-10 space-y-5">
        <div className="flex items-center gap-2 text-xl sm:text-2xl font-black">
          <Calculator className="w-6 h-6 text-[#C48B28]" /> How much will my print cost?
        </div>

        <section className="bg-white rounded-3xl border border-[#C48B28]/25 p-5 sm:p-6 space-y-5 shadow-sm">
          <label className="block">
            <span className="text-xs font-bold text-slate-600 uppercase tracking-wider">Pages in your document</span>
            <input
              type="number"
              min={1}
              max={2000}
              inputMode="numeric"
              value={pagesInput}
              onChange={(e) => setPagesInput(e.target.value)}
              className="mt-2 w-full min-h-[44px] border border-slate-300 rounded-xl px-3 text-sm font-semibold focus:outline-hidden focus:ring-2 focus:ring-[#C48B28]"
            />
          </label>

          <div>
            <span className="text-xs font-bold text-slate-600 uppercase tracking-wider">Pages to print</span>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <button type="button" className={btn(pageMode === 'all')} onClick={() => setPageMode('all')}>
                All pages
              </button>
              <button type="button" className={btn(pageMode === 'custom')} onClick={() => setPageMode('custom')}>
                Choose pages
              </button>
            </div>
            {pageMode === 'custom' && (
              <>
                <input
                  type="text"
                  value={options.page_range || ''}
                  onChange={(e) => set({ page_range: e.target.value })}
                  placeholder="e.g. 1-5, 8"
                  className="mt-2 w-full min-h-[44px] border border-slate-300 rounded-xl px-3 text-sm font-semibold focus:outline-hidden focus:ring-2 focus:ring-[#C48B28]"
                />
                {rangeError && <p className="mt-1 text-[11px] font-semibold text-red-600">{rangeError}</p>}
              </>
            )}
          </div>

          <div>
            <span className="text-xs font-bold text-slate-600 uppercase tracking-wider">Colour</span>
            <div className="mt-2 grid grid-cols-3 gap-2">
              <button type="button" className={btn(options.color_type === 'BW')} onClick={() => set({ color_type: 'BW' })}>
                B&amp;W ₹{options.paper_size === 'A3' ? pricing.a3_bw : pricing.a4_bw}
              </button>
              <button type="button" className={btn(options.color_type === 'COLOR')} onClick={() => set({ color_type: 'COLOR' })}>
                Colour ₹{options.paper_size === 'A3' ? pricing.a3_color : pricing.a4_color}
              </button>
              <button type="button" className={btn(options.color_type === 'MIXED')} onClick={() => set({ color_type: 'MIXED' })}>
                Some pages
              </button>
            </div>
            {options.color_type === 'MIXED' && (
              <>
                <input
                  type="text"
                  value={options.custom_color_pages || ''}
                  onChange={(e) => set({ custom_color_pages: e.target.value })}
                  placeholder="Colour pages, e.g. 1, 5-6"
                  className="mt-2 w-full min-h-[44px] border border-slate-300 rounded-xl px-3 text-sm font-semibold focus:outline-hidden focus:ring-2 focus:ring-[#C48B28]"
                />
                {colorError && <p className="mt-1 text-[11px] font-semibold text-red-600">{colorError}</p>}
              </>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <span className="text-xs font-bold text-slate-600 uppercase tracking-wider">Paper</span>
              <div className="mt-2 grid grid-cols-2 gap-2">
                <button type="button" className={btn(options.paper_size === 'A4')} onClick={() => set({ paper_size: 'A4' })}>A4</button>
                <button type="button" className={btn(options.paper_size === 'A3')} onClick={() => set({ paper_size: 'A3' })}>A3</button>
              </div>
            </div>
            <div>
              <span className="text-xs font-bold text-slate-600 uppercase tracking-wider">Sides</span>
              <div className="mt-2 grid grid-cols-2 gap-2">
                <button type="button" className={btn(options.side_type === 'SINGLE')} onClick={() => set({ side_type: 'SINGLE' })}>Single</button>
                <button type="button" className={btn(options.side_type === 'DOUBLE')} onClick={() => set({ side_type: 'DOUBLE' })}>Double</button>
              </div>
            </div>
            <div>
              <span className="text-xs font-bold text-slate-600 uppercase tracking-wider">Pages per side</span>
              <div className="mt-2 grid grid-cols-3 gap-2">
                {([1, 2, 4] as const).map((n) => (
                  <button key={n} type="button" className={btn((options.pages_per_sheet || 1) === n)} onClick={() => set({ pages_per_sheet: n })}>
                    {n === 1 ? 'Normal' : `${n} per side`}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <span className="text-xs font-bold text-slate-600 uppercase tracking-wider">Copies</span>
              <div className="mt-2 flex items-center justify-between border border-slate-300 rounded-xl p-1 min-h-[44px]">
                <button type="button" aria-label="Fewer copies" className="w-9 h-9 rounded-lg bg-slate-100 font-bold cursor-pointer" onClick={() => set({ copies: Math.max(1, options.copies - 1) })}>-</button>
                <span className="font-extrabold text-sm">{options.copies}</span>
                <button type="button" aria-label="More copies" className="w-9 h-9 rounded-lg bg-slate-100 font-bold cursor-pointer" onClick={() => set({ copies: Math.min(500, options.copies + 1) })}>+</button>
              </div>
            </div>
            <label className="block">
              <span className="text-xs font-bold text-slate-600 uppercase tracking-wider">Binding</span>
              <select
                value={options.binding_type}
                onChange={(e) => set({ binding_type: e.target.value as PrintOptions['binding_type'] })}
                className="mt-2 w-full min-h-[44px] border border-slate-300 rounded-xl px-3 text-sm font-semibold bg-white"
              >
                <option value="NONE">No binding</option>
                <option value="SPIRAL">Spiral (+₹{pricing.spiral_binding} per copy)</option>
                <option value="STAPLE">Glass sheet (+₹{pricing.stapling} per copy)</option>
              </select>
            </label>
            <div className="flex flex-col justify-end gap-2">
              <label className="flex items-center gap-2 text-sm font-semibold">
                <input type="checkbox" checked={options.lamination} onChange={(e) => set({ lamination: e.target.checked })} />
                Lamination (+₹{pricing.lamination} per copy)
              </label>
              <label className="flex items-center gap-2 text-sm font-semibold">
                <input type="checkbox" checked={options.urgency === 'URGENT'} onChange={(e) => set({ urgency: e.target.checked ? 'URGENT' : 'NORMAL' })} />
                Urgent (+₹{pricing.urgent_fee})
              </label>
            </div>
          </div>
        </section>

        <section className="bg-[#422C09] text-[#FFF5E1] rounded-3xl p-5 sm:p-6 shadow-lg">
          <div className="text-xs font-bold uppercase tracking-wider text-[#EBC176]">Estimated total</div>
          <div className="text-4xl font-black mt-1">₹{b.final_total}</div>
          <ul className="mt-3 text-xs text-[#FFF5E1]/85 space-y-1">
            <li>
              {b.selected_pages} of {b.document_pages} pages
              {(b.pages_per_sheet || 1) > 1 ? ` on ${b.printed_sides} printed sides` : ''} × {b.copies}{' '}
              {b.copies === 1 ? 'copy' : 'copies'} = ₹{b.printing_cost}
            </li>
            {b.binding_cost + b.stapling_cost > 0 && <li>Binding: ₹{b.binding_cost + b.stapling_cost}</li>}
            {b.lamination_cost > 0 && <li>Lamination: ₹{b.lamination_cost}</li>}
            {b.urgency_cost > 0 && <li>Urgent: ₹{b.urgency_cost}</li>}
            {b.discount > 0 && <li>Discount (orders over ₹300): −₹{b.discount}</li>}
            <li>Paper used: {b.total_sheets} {b.total_sheets === 1 ? 'sheet' : 'sheets'}</li>
          </ul>
          <p className="mt-3 text-[11px] text-[#FFF5E1]/60">
            The final price is confirmed after you upload your file. {SHOP_INFO.name} • {SHOP_INFO.address}
          </p>
          <button
            type="button"
            onClick={onBack}
            className="mt-4 w-full min-h-[48px] rounded-2xl bg-[#C48B28] hover:bg-[#B07A20] text-[#FFF5E1] font-black text-sm cursor-pointer"
          >
            Start printing
          </button>
        </section>
      </main>
    </div>
  );
};
