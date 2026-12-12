import React, { useEffect, useState } from 'react';
import { Star } from 'lucide-react';
import { apiFetch } from '../config/api';
import type { OrderFeedback } from '../types/printease';

/** After pickup: "How was your print?" 1–5 stars + optional comment (once per order). */
export const OrderRating: React.FC<{ orderId: string }> = ({ orderId }) => {
  const [loading, setLoading] = useState(true);
  const [saved, setSaved] = useState<OrderFeedback | null>(null);
  const [rating, setRating] = useState(0);
  const [hover, setHover] = useState(0);
  const [comment, setComment] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiFetch(`/api/orders/${encodeURIComponent(orderId)}/feedback`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled) setSaved(d?.feedback || null);
      })
      .catch(() => {})
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [orderId]);

  if (loading) return null;

  if (saved) {
    return (
      <div className="inline-flex items-center gap-1.5 text-[11px] font-bold text-[#422C09] bg-[#C48B28]/10 px-2.5 py-1 rounded-lg">
        <span>You rated</span>
        {[1, 2, 3, 4, 5].map((n) => (
          <Star key={n} className={`w-3.5 h-3.5 ${n <= saved.rating ? 'fill-[#C48B28] text-[#C48B28]' : 'text-slate-300'}`} />
        ))}
        <span>Thank you!</span>
      </div>
    );
  }

  const submit = async () => {
    if (rating < 1) {
      setError('Tap a star first.');
      return;
    }
    setSending(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/orders/${encodeURIComponent(orderId)}/feedback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rating, comment: comment.trim() || undefined }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.feedback) setSaved(data.feedback);
      else if (res.status === 409) setSaved({ order_id: orderId, rating, created_at: new Date().toISOString() });
      else setError(data.error || 'Could not send your rating. Please try again.');
    } catch {
      setError('Could not send your rating. Please check your internet.');
    } finally {
      setSending(false);
    }
  };

  const shown = hover || rating;
  return (
    <div className="rounded-xl border border-[#C48B28]/30 bg-[#FFF5E1]/60 p-3 space-y-2 max-w-md">
      <div className="text-xs font-bold text-[#422C09]">How was your print?</div>
      <div className="flex items-center gap-1" onMouseLeave={() => setHover(0)}>
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            aria-label={`${n} star${n === 1 ? '' : 's'}`}
            onMouseEnter={() => setHover(n)}
            onClick={() => setRating(n)}
            className="p-1 cursor-pointer"
          >
            <Star className={`w-6 h-6 ${n <= shown ? 'fill-[#C48B28] text-[#C48B28]' : 'text-slate-300'}`} />
          </button>
        ))}
      </div>
      {rating > 0 && (
        <>
          <textarea
            value={comment}
            onChange={(e) => setComment(e.target.value.slice(0, 500))}
            rows={2}
            placeholder="Anything we can do better? (optional)"
            className="w-full text-xs border border-slate-300 rounded-lg p-2 focus:outline-hidden focus:ring-2 focus:ring-[#C48B28] bg-white"
          />
          <button
            type="button"
            onClick={submit}
            disabled={sending}
            className="min-h-[40px] px-4 rounded-xl bg-[#C48B28] hover:bg-[#A9741D] text-[#FFF5E1] text-xs font-bold cursor-pointer disabled:opacity-60"
          >
            {sending ? 'Sending…' : 'Send rating'}
          </button>
        </>
      )}
      {error && <p className="text-[11px] font-semibold text-red-600">{error}</p>}
    </div>
  );
};
