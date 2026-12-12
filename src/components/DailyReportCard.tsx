import React, { useMemo, useState } from 'react';
import { CalendarDays, Download, Share2 } from 'lucide-react';
import type { Order } from '../types/printease';
import { getOrderTotal, isOrderPaid } from '../utils/orderUtils';
import { SHOP_INFO } from '../config/shop';

/** India date (YYYY-MM-DD) for a timestamp */
function indiaDate(iso: string | number | Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(iso));
}

function prettyDate(day: string): string {
  return new Date(`${day}T12:00:00+05:30`).toLocaleDateString('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'Asia/Kolkata',
  });
}

const csvCell = (v: unknown) => {
  let s = String(v ?? '');
  // Stop spreadsheet apps from running text that starts like a formula
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};

/** Owner: one-day summary (orders, money, pages, paper) with CSV download and WhatsApp share. */
export const DailyReportCard: React.FC<{ orders: Order[] }> = ({ orders }) => {
  const days = useMemo(() => {
    const list: string[] = [];
    for (let i = 0; i < 7; i++) list.push(indiaDate(Date.now() - i * 86400_000));
    return list;
  }, []);
  const [day, setDay] = useState(days[0]);

  const r = useMemo(() => {
    const ofDay = orders.filter((o) => o.created_at && indiaDate(o.created_at) === day);
    const paid = ofDay.filter((o) => isOrderPaid(o) && o.order_status !== 'CANCELLED');
    const sum = (list: Order[], f: (o: Order) => number) => list.reduce((s, o) => s + (Number(f(o)) || 0), 0);
    const copies = (o: Order) => Math.max(1, Number(o.options?.copies || 1));
    const isWallet = (o: Order) => /wallet/i.test(String(o.payment_method || ''));
    const revenue = Math.round(sum(paid, getOrderTotal) * 100) / 100;
    const walletRevenue = Math.round(sum(paid.filter(isWallet), getOrderTotal) * 100) / 100;
    return {
      ofDay,
      paid,
      revenue,
      walletRevenue,
      onlineRevenue: Math.round((revenue - walletRevenue) * 100) / 100,
      sides: sum(paid, (o) => Number(o.price_breakdown?.printed_sides ?? o.page_count ?? 0) * copies(o)),
      colourSides: sum(paid, (o) => Number(o.price_breakdown?.color_pages_count ?? 0) * copies(o)),
      sheetsA4: sum(paid.filter((o) => o.options?.paper_size !== 'A3'), (o) => Number(o.price_breakdown?.total_sheets ?? 0)),
      sheetsA3: sum(paid.filter((o) => o.options?.paper_size === 'A3'), (o) => Number(o.price_breakdown?.total_sheets ?? 0)),
      toPrint: paid.filter((o) => !['READY_FOR_PICKUP', 'COMPLETED'].includes(o.order_status)).length,
      waitingPickup: paid.filter((o) => o.order_status === 'READY_FOR_PICKUP').length,
      done: paid.filter((o) => o.order_status === 'COMPLETED').length,
      unpaid: ofDay.filter((o) => !isOrderPaid(o)).length,
    };
  }, [orders, day]);

  const summaryText = [
    `${SHOP_INFO.name} report — ${prettyDate(day)}`,
    `Paid orders: ${r.paid.length}`,
    `Sales: ₹${r.revenue} (online ₹${r.onlineRevenue}, wallet ₹${r.walletRevenue})`,
    `Printed sides: ${r.sides} (colour ${r.colourSides})`,
    `Paper used: A4 ${r.sheetsA4} sheets${r.sheetsA3 ? `, A3 ${r.sheetsA3} sheets` : ''}`,
    `Still to print: ${r.toPrint} • Waiting for pickup: ${r.waitingPickup} • Picked up: ${r.done}`,
    r.unpaid ? `Not paid: ${r.unpaid}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const downloadCsv = () => {
    const header = ['Order', 'Time', 'Customer', 'Phone', 'File', 'Pages', 'Copies', 'Paper', 'Colour', 'Amount', 'Payment', 'Status'];
    const rows = r.ofDay.map((o) => [
      o.order_id,
      new Date(o.created_at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' }),
      o.customer_name,
      o.customer_phone,
      o.file_name,
      o.options?.page_range ? `${o.options.page_range} (of ${o.page_count})` : o.page_count,
      o.options?.copies,
      o.options?.paper_size,
      o.options?.color_type,
      getOrderTotal(o),
      isOrderPaid(o) ? o.payment_method || 'Paid' : 'Not paid',
      o.order_status,
    ]);
    const csv = '﻿' + [header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `PrintEase report ${day}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const shareWhatsApp = () => {
    window.open(`https://wa.me/?text=${encodeURIComponent(summaryText)}`, '_blank', 'noopener,noreferrer');
  };

  const tile = (label: string, value: React.ReactNode, sub?: string) => (
    <div className="rounded-2xl bg-slate-50 border border-slate-200 p-3">
      <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">{label}</div>
      <div className="text-xl font-black text-slate-900 mt-0.5">{value}</div>
      {sub && <div className="text-[11px] font-semibold text-slate-500">{sub}</div>}
    </div>
  );

  return (
    <div className="bg-white rounded-3xl border border-slate-200 p-5 sm:p-6 shadow-xs space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-sm font-black text-slate-900 flex items-center gap-2">
          <CalendarDays className="w-4 h-4 text-[#C48B28]" /> Daily report
        </h3>
        <select
          value={day}
          onChange={(e) => setDay(e.target.value)}
          className="min-h-[40px] border border-slate-300 rounded-xl px-3 text-xs font-bold bg-white"
          aria-label="Choose day"
        >
          {days.map((d, i) => (
            <option key={d} value={d}>
              {i === 0 ? 'Today' : i === 1 ? 'Yesterday' : prettyDate(d)}
            </option>
          ))}
        </select>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        {tile('Sales', `₹${r.revenue}`, `Online ₹${r.onlineRevenue} • Wallet ₹${r.walletRevenue}`)}
        {tile('Paid orders', r.paid.length, r.unpaid ? `${r.unpaid} not paid` : undefined)}
        {tile('Printed sides', r.sides, `Colour ${r.colourSides}`)}
        {tile('Paper used', `${r.sheetsA4}`, `A4 sheets${r.sheetsA3 ? ` • A3 ${r.sheetsA3}` : ''}`)}
      </div>
      <div className="text-xs font-semibold text-slate-600">
        Still to print: <b>{r.toPrint}</b> • Waiting for pickup: <b>{r.waitingPickup}</b> • Picked up: <b>{r.done}</b>
      </div>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={downloadCsv}
          disabled={r.ofDay.length === 0}
          className="min-h-[40px] px-4 rounded-xl border border-[#C48B28]/50 bg-[#FFF5E1] text-[#422C09] text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
        >
          <Download className="w-4 h-4" /> Download (Excel)
        </button>
        <button
          type="button"
          onClick={shareWhatsApp}
          className="min-h-[40px] px-4 rounded-xl bg-[#25D366] hover:bg-[#1EBE5A] text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
        >
          <Share2 className="w-4 h-4" /> Send on WhatsApp
        </button>
      </div>
      <p className="text-[11px] text-slate-400">Orders are kept for 7 days, so reports go back one week.</p>
    </div>
  );
};
