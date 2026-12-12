import React, { useEffect, useState } from 'react';
import { CalendarOff, Layers, Plus, Trash2 } from 'lucide-react';
import { apiFetch } from '../config/api';
import type { PaperStockItem, ShopHoliday } from '../types/printease';

const indiaToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const prettyDate = (d: string) =>
  new Date(`${d}T12:00:00+05:30`).toLocaleDateString('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  });

const card = 'bg-white rounded-3xl border border-slate-200 p-5 sm:p-6 shadow-xs space-y-4';
const input =
  'min-h-[44px] border border-slate-300 rounded-xl px-3 text-sm font-semibold bg-white focus:outline-hidden focus:ring-2 focus:ring-[#C48B28]';
const primaryBtn =
  'min-h-[44px] px-4 rounded-xl bg-[#C48B28] hover:bg-[#A9741D] text-[#FFF5E1] text-xs font-bold cursor-pointer disabled:opacity-60 flex items-center justify-center gap-1.5';

/** Owner: days the shop is closed. On these days the shop shows "Closed" and new orders pause. */
const HolidaysCard: React.FC<{ initial: ShopHoliday[]; onSaved?: () => void }> = ({ initial, onSaved }) => {
  const [list, setList] = useState<ShopHoliday[]>(initial);
  const [date, setDate] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => setList(initial), [initial]);

  const save = async (next: ShopHoliday[]) => {
    setSaving(true);
    setMsg(null);
    try {
      const res = await apiFetch('/api/shop-status/holidays', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ holidays: next }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not save.');
      setList(data.shop_status?.holidays || next);
      setMsg({ ok: true, text: 'Saved.' });
      onSaved?.();
    } catch (e: any) {
      setMsg({ ok: false, text: e?.message || 'Could not save. Please try again.' });
    } finally {
      setSaving(false);
    }
  };

  const add = () => {
    if (!date) {
      setMsg({ ok: false, text: 'Pick a date first.' });
      return;
    }
    if (date < indiaToday()) {
      setMsg({ ok: false, text: 'That date has already passed.' });
      return;
    }
    const next = [...list.filter((h) => h.date !== date), { date, note: note.trim() || undefined }];
    setDate('');
    setNote('');
    save(next);
  };

  return (
    <div className={card}>
      <h3 className="text-sm font-black text-slate-900 flex items-center gap-2">
        <CalendarOff className="w-4 h-4 text-[#C48B28]" /> Holidays (shop closed all day)
      </h3>
      <div className="flex flex-col sm:flex-row gap-2">
        <input type="date" min={indiaToday()} value={date} onChange={(e) => setDate(e.target.value)} className={input} aria-label="Holiday date" />
        <input
          type="text"
          value={note}
          maxLength={80}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Reason (optional), e.g. Diwali"
          className={`${input} flex-1`}
        />
        <button type="button" onClick={add} disabled={saving} className={primaryBtn}>
          <Plus className="w-4 h-4" /> Add
        </button>
      </div>
      {list.length === 0 ? (
        <p className="text-xs text-slate-500">No holidays added. On a holiday the shop shows "Closed" and new orders pause.</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {list.map((h) => (
            <li key={h.date} className="flex items-center justify-between gap-3 py-2">
              <span className="text-sm font-bold text-slate-800">
                {prettyDate(h.date)}
                {h.note && <span className="font-semibold text-slate-500"> — {h.note}</span>}
              </span>
              <button
                type="button"
                onClick={() => save(list.filter((x) => x.date !== h.date))}
                disabled={saving}
                className="p-2 rounded-lg text-rose-600 hover:bg-rose-50 cursor-pointer"
                aria-label={`Remove holiday ${h.date}`}
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="text-[11px] text-slate-400">"Force open" in shop status still opens the shop on a holiday.</p>
      {msg && <p className={`text-xs font-semibold ${msg.ok ? 'text-emerald-700' : 'text-red-600'}`}>{msg.text}</p>}
    </div>
  );
};

const NEVER_SET = new Date(0).toISOString();

/** Owner: sheets on the shelf. Taken off automatically when an order is marked Ready. */
const PaperStockCard: React.FC = () => {
  const [stock, setStock] = useState<PaperStockItem[] | null>(null);
  const [draft, setDraft] = useState<Record<string, { count: string; alert: string }>>({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const apply = (items: PaperStockItem[]) => {
    setStock(items);
    setDraft(Object.fromEntries(items.map((s) => [s.paper_size, { count: '', alert: String(s.low_alert) }])));
  };

  useEffect(() => {
    apiFetch('/api/paper-stock')
      .then((r) => r.json().then((d) => ({ ok: r.ok, d })))
      .then(({ ok, d }) => (ok ? apply(d.stock) : setMsg({ ok: false, text: d.error || 'Could not load paper stock.' })))
      .catch(() => setMsg({ ok: false, text: 'Could not load paper stock.' }));
  }, []);

  const update = async (body: Record<string, unknown>, okText: string) => {
    setBusy(true);
    setMsg(null);
    try {
      const res = await apiFetch('/api/paper-stock', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not save.');
      apply(data.stock);
      setMsg({ ok: true, text: okText });
    } catch (e: any) {
      setMsg({ ok: false, text: e?.message || 'Could not save. Please try again.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={card}>
      <h3 className="text-sm font-black text-slate-900 flex items-center gap-2">
        <Layers className="w-4 h-4 text-[#C48B28]" /> Paper stock
      </h3>
      {!stock && !msg && <p className="text-xs text-slate-500">Loading…</p>}
      {stock?.map((s) => {
        const notSet = s.updated_at === NEVER_SET;
        const low = !notSet && s.sheets <= s.low_alert;
        const d = draft[s.paper_size] || { count: '', alert: String(s.low_alert) };
        const setD = (patch: Partial<typeof d>) => setDraft((x) => ({ ...x, [s.paper_size]: { ...d, ...patch } }));
        return (
          <div key={s.paper_size} className={`rounded-2xl border p-4 space-y-3 ${low ? 'border-rose-300 bg-rose-50' : 'border-slate-200 bg-slate-50/50'}`}>
            <div className="flex items-end justify-between gap-3">
              <div>
                <div className="text-xs font-bold uppercase tracking-wider text-slate-500">{s.paper_size} paper</div>
                <div className={`text-2xl font-black ${low ? 'text-rose-700' : 'text-slate-900'}`}>
                  {notSet ? 'Not set yet' : `${s.sheets.toLocaleString('en-IN')} sheets`}
                </div>
                {!notSet && <div className="text-[11px] font-semibold text-slate-500">About {Math.floor(s.sheets / 500)} reams</div>}
              </div>
              {low && <span className="text-[11px] font-black text-white bg-rose-600 px-2 py-1 rounded-lg">Running low — buy more</span>}
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy || notSet}
                onClick={() => update({ paper_size: s.paper_size, add: 500 }, `Added 500 ${s.paper_size} sheets.`)}
                className={primaryBtn}
              >
                + 1 ream (500)
              </button>
              <input
                type="number"
                min={0}
                inputMode="numeric"
                value={d.count}
                onChange={(e) => setD({ count: e.target.value })}
                placeholder="Counted sheets"
                className={`${input} w-40`}
                aria-label={`Counted ${s.paper_size} sheets`}
              />
              <button
                type="button"
                disabled={busy || d.count === ''}
                onClick={() => update({ paper_size: s.paper_size, sheets: Number(d.count) }, `${s.paper_size} stock set.`)}
                className="min-h-[44px] px-4 rounded-xl border border-[#C48B28]/50 bg-white text-[#422C09] text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                Set count
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-slate-600">
              <span>Warn me below</span>
              <input
                type="number"
                min={0}
                inputMode="numeric"
                value={d.alert}
                onChange={(e) => setD({ alert: e.target.value })}
                className={`${input} w-28 min-h-[36px]`}
                aria-label={`${s.paper_size} low stock warning level`}
              />
              <span>sheets</span>
              <button
                type="button"
                disabled={busy || d.alert === '' || Number(d.alert) === s.low_alert}
                onClick={() => update({ paper_size: s.paper_size, low_alert: Number(d.alert) }, 'Warning level saved.')}
                className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white font-bold cursor-pointer disabled:opacity-40"
              >
                Save
              </button>
            </div>
          </div>
        );
      })}
      <p className="text-[11px] text-slate-400">
        First count the sheets on the shelf and press "Set count". After that, sheets are taken off by themselves when you mark an order Ready.
      </p>
      {msg && <p className={`text-xs font-semibold ${msg.ok ? 'text-emerald-700' : 'text-red-600'}`}>{msg.text}</p>}
    </div>
  );
};

/** Small warning shown at the top of the owner's order queue when paper is running low. */
export const LowPaperBanner: React.FC<{ onOpenTools?: () => void }> = ({ onOpenTools }) => {
  const [low, setLow] = useState<PaperStockItem[]>([]);
  useEffect(() => {
    apiFetch('/api/paper-stock')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) =>
        setLow(((d?.stock || []) as PaperStockItem[]).filter((s) => s.updated_at !== NEVER_SET && s.sheets <= s.low_alert))
      )
      .catch(() => {});
  }, []);
  if (low.length === 0) return null;
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-800">
      <span>
        Paper running low: {low.map((s) => `${s.paper_size} ${s.sheets} sheets`).join(', ')}
      </span>
      {onOpenTools && (
        <button type="button" onClick={onOpenTools} className="text-xs font-bold underline cursor-pointer">
          Update stock
        </button>
      )}
    </div>
  );
};

export const ShopToolsView: React.FC = () => {
  const [holidays, setHolidays] = useState<ShopHoliday[]>([]);
  const loadStatus = () =>
    apiFetch('/api/shop-status')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && setHolidays(d.holidays || []))
      .catch(() => {});
  useEffect(() => {
    loadStatus();
  }, []);
  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
      <PaperStockCard />
      <HolidaysCard initial={holidays} onSaved={loadStatus} />
    </div>
  );
};
