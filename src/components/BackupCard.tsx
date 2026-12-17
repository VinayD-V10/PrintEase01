import { useEffect, useState } from 'react';
import { DatabaseBackup, Download, RefreshCw } from 'lucide-react';
import { apiFetch, getStoredToken } from '../config/api';

interface BackupInfo {
  name: string;
  size: number;
  created_at: string;
}

function authHeaders(): Record<string, string> {
  const token = getStoredToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

function when(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '—';
  return d.toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

/** Owner Profile: latest data backup, with "Download" and "Back up now". */
export function BackupCard() {
  const [latest, setLatest] = useState<BackupInfo | null>(null);
  const [count, setCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<'' | 'backup' | 'download'>('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const load = async () => {
    setLoading(true);
    try {
      const res = await apiFetch('/api/backups', { headers: authHeaders() });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || 'Could not load backups.');
      const list: BackupInfo[] = Array.isArray(data.backups) ? data.backups : [];
      setLatest(list[0] || null);
      setCount(list.length);
    } catch (e: any) {
      setError(e?.message || 'Could not load backups.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const backupNow = async () => {
    setBusy('backup');
    setError('');
    setMessage('');
    try {
      const res = await apiFetch('/api/backups', { method: 'POST', headers: authHeaders() });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || 'Backup failed.');
      setMessage('Backup saved.');
      await load();
    } catch (e: any) {
      setError(e?.message || 'Backup failed.');
    } finally {
      setBusy('');
    }
  };

  const download = async () => {
    if (!latest) return;
    setBusy('download');
    setError('');
    setMessage('');
    try {
      const res = await apiFetch(`/api/backups/${encodeURIComponent(latest.name)}/download`, { headers: authHeaders() });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.url) throw new Error(data?.error || 'Could not download.');
      try {
        const fileRes = await fetch(data.url, { credentials: 'omit' });
        if (!fileRes.ok) throw new Error('download failed');
        const blobUrl = URL.createObjectURL(await fileRes.blob());
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = latest.name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
      } catch {
        window.open(data.url, '_blank', 'noopener');
      }
      setMessage('Downloaded. Keep a copy in Google Drive or on your computer.');
    } catch (e: any) {
      setError(e?.message || 'Could not download.');
    } finally {
      setBusy('');
    }
  };

  return (
    <div className="flex items-start gap-3">
      <div className="w-9 h-9 rounded-xl bg-[#FFF5E1] border border-[#C48B28]/30 text-[#C48B28] flex items-center justify-center shrink-0">
        <DatabaseBackup className="w-4 h-4" />
      </div>
      <div className="min-w-0 flex-1">
        <span className="block text-xs sm:text-sm font-bold text-slate-800">Data backup</span>
        <span className="block text-[11px] leading-snug text-slate-500 mt-0.5">
          {loading
            ? 'Checking…'
            : latest
              ? `Last backup: ${when(latest.created_at)} · ${Math.max(1, Math.round(latest.size / 1024))} KB · ${count} kept`
              : 'No backup yet. One is made automatically every day.'}
        </span>
        <span className="block text-[11px] leading-snug text-slate-400 mt-0.5">
          Orders, payments, wallets, customers and settings. Automatic every day, last 14 kept.
        </span>
        {message && <span className="block text-[11px] font-semibold text-emerald-700 mt-1">{message}</span>}
        {error && <span className="block text-[11px] font-semibold text-rose-600 mt-1">{error}</span>}
        <div className="mt-2 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={download}
            disabled={!latest || busy !== ''}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#422C09] px-3 py-2 text-[11px] font-bold text-[#FFF5E1] hover:bg-[#5A3C0B] disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
          >
            <Download className="w-3.5 h-3.5" />
            {busy === 'download' ? 'Downloading…' : 'Download backup'}
          </button>
          <button
            type="button"
            onClick={backupNow}
            disabled={busy !== ''}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#C48B28]/50 bg-white px-3 py-2 text-[11px] font-bold text-[#5A3C0B] hover:bg-[#FFF5E1] disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${busy === 'backup' ? 'animate-spin' : ''}`} />
            {busy === 'backup' ? 'Backing up…' : 'Back up now'}
          </button>
        </div>
      </div>
    </div>
  );
}
