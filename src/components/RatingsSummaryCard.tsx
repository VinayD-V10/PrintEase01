import React, { useEffect, useState } from 'react';
import { Star, RefreshCw } from 'lucide-react';
import { apiFetch } from '../config/api';

interface Summary {
  count: number;
  average: number | null;
  stars: number[];
  recent: { order_id: string; customer_name: string; rating: number; comment: string | null; created_at: string }[];
}

/** Owner: what students think — average stars and latest comments. */
export const RatingsSummaryCard: React.FC = () => {
  const [data, setData] = useState<Summary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch('/api/orders/feedback-summary');
      const json = await res.json().catch(() => ({}));
      if (res.ok) setData(json);
      else setError(json.error || 'Could not load ratings.');
    } catch {
      setError('Could not load ratings.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  return (
    <div className="bg-white rounded-3xl border border-slate-200 p-5 sm:p-6 shadow-xs">
      <div className="flex items-center justify-between gap-3 mb-3">
        <h3 className="text-sm font-black text-slate-900 flex items-center gap-2">
          <Star className="w-4 h-4 fill-[#C48B28] text-[#C48B28]" /> Customer ratings
        </h3>
        <button
          type="button"
          onClick={load}
          disabled={loading}
          className="text-xs font-bold text-slate-600 hover:text-slate-900 flex items-center gap-1 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
        </button>
      </div>
      {error && <p className="text-xs font-semibold text-red-600">{error}</p>}
      {data && data.count === 0 && (
        <p className="text-xs text-slate-500">No ratings yet. Students can rate an order after they pick it up.</p>
      )}
      {data && data.count > 0 && (
        <div className="space-y-4">
          <div className="flex items-end gap-3">
            <span className="text-3xl font-black text-slate-900">{data.average}</span>
            <span className="text-xs font-semibold text-slate-500 pb-1">
              out of 5 • {data.count} {data.count === 1 ? 'rating' : 'ratings'}
            </span>
          </div>
          <div className="space-y-1">
            {[5, 4, 3, 2, 1].map((n) => {
              const c = data.stars[n - 1] || 0;
              return (
                <div key={n} className="flex items-center gap-2 text-[11px] font-bold text-slate-600">
                  <span className="w-6">{n}★</span>
                  <div className="flex-1 h-2 rounded-full bg-slate-100 overflow-hidden">
                    <div className="h-full bg-[#C48B28]" style={{ width: `${(c / data.count) * 100}%` }} />
                  </div>
                  <span className="w-6 text-right">{c}</span>
                </div>
              );
            })}
          </div>
          {data.recent.some((r) => r.comment) && (
            <ul className="space-y-2">
              {data.recent
                .filter((r) => r.comment)
                .slice(0, 5)
                .map((r) => (
                  <li key={r.order_id} className="text-xs bg-slate-50 rounded-xl p-2.5">
                    <div className="font-bold text-slate-800">
                      {'★'.repeat(r.rating)}
                      <span className="text-slate-300">{'★'.repeat(5 - r.rating)}</span> {r.customer_name} • #{r.order_id}
                    </div>
                    <div className="text-slate-600 mt-0.5">{r.comment}</div>
                  </li>
                ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
};
