import React, { useEffect, useState } from 'react';
import { Clock, CheckCircle2, Users } from 'lucide-react';
import { apiFetch } from '../config/api';
import { useT } from '../i18n';

interface QueueInfo {
  ready: boolean;
  inQueue?: boolean;
  ordersAhead: number | null;
  estimatedReadyAt: string | null;
}

const QUEUE_STATUSES = ['PAID', 'RECEIVED', 'PRINTING', 'BINDING', 'READY_FOR_PICKUP'];

/** "3 orders ahead • ready around 2:40 PM" — refreshes every 30 seconds while the order is in the queue. */
export const QueueStatusBadge: React.FC<{ orderId: string; orderStatus?: string; compact?: boolean }> = ({
  orderId,
  orderStatus,
  compact = false,
}) => {
  const [info, setInfo] = useState<QueueInfo | null>(null);
  const { t } = useT();
  const active = QUEUE_STATUSES.includes(String(orderStatus || ''));

  useEffect(() => {
    if (!orderId || !active) {
      setInfo(null);
      return;
    }
    let cancelled = false;
    const load = async () => {
      try {
        const res = await apiFetch(`/api/orders/${encodeURIComponent(orderId)}/queue`);
        if (!res.ok) return;
        const data = await res.json();
        if (!cancelled) setInfo(data);
      } catch {
        // keep the last known value
      }
    };
    load();
    const timer = setInterval(load, 30_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [orderId, orderStatus, active]);

  if (!active || !info) return null;

  const base = compact
    ? 'inline-flex items-center gap-1.5 text-[11px] font-bold px-2.5 py-1 rounded-lg'
    : 'flex items-center gap-2.5 text-sm font-bold px-4 py-3 rounded-2xl border';

  if (info.ready) {
    return (
      <div className={`${base} bg-emerald-50 text-emerald-800 border-emerald-200`}>
        <CheckCircle2 className="w-4 h-4 shrink-0" />
        <span>{t('queue.ready')}</span>
      </div>
    );
  }

  if (!info.inQueue || !info.estimatedReadyAt) return null;

  const time = new Date(info.estimatedReadyAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
  const ahead = info.ordersAhead ?? 0;
  return (
    <div className={`${base} bg-[#C48B28]/10 text-[#422C09] border-[#C48B28]/30`}>
      {ahead > 0 ? <Users className="w-4 h-4 shrink-0 text-[#C48B28]" /> : <Clock className="w-4 h-4 shrink-0 text-[#C48B28]" />}
      <span>
        {ahead === 0 ? t('queue.next') : ahead === 1 ? t('queue.aheadOne') : t('queue.ahead', { n: ahead })} •{' '}
        {t('queue.readyAround', { time })}
      </span>
    </div>
  );
};
