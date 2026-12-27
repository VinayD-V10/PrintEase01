import React, { useCallback, useEffect, useState } from 'react';
import { Check, HardDrive, Plus, Printer, RefreshCw, Trash2 } from 'lucide-react';
import { apiFetch, getStoredToken } from '../config/api';

interface MyFile {
  file_id: string;
  file_name: string;
  mime_type: string;
  file_size: number;
  page_count: number;
  created_at: string;
  order_id: string | null;
  /** Paid for: kept until the customer deletes it */
  saved: boolean;
  /** The shop still has to print it */
  printing: boolean;
}

interface Props {
  onStartPrintNew: () => void;
  onRefreshOrders?: () => void;
}

const authHeaders = (): Record<string, string> => {
  const token = getStoredToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
};

function sizeLabel(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** "My Files": the customer's documents, kept until they delete them. */
export const StoredFilesView: React.FC<Props> = ({ onStartPrintNew, onRefreshOrders }) => {
  const [files, setFiles] = useState<MyFile[] | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [confirmDelete, setConfirmDelete] = useState<MyFile | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    setError('');
    try {
      const res = await apiFetch('/api/files/mine', { headers: authHeaders() });
      const data = await res.json().catch(() => ({} as any));
      if (!res.ok) throw new Error(data.error || 'Could not load your files. Please try again.');
      setFiles(data.files || []);
    } catch (e: any) {
      setError(e?.message || 'Could not load your files. Please try again.');
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const printAgain = (file: MyFile) => {
    try {
      // The upload page picks this up, so the file does not have to be uploaded again
      const draft = JSON.parse(localStorage.getItem('printease_order_draft') || '{}');
      localStorage.setItem(
        'printease_order_draft',
        JSON.stringify({
          ...draft,
          // Page choices belong to the previous document
          options: draft.options ? { ...draft.options, page_range: '', custom_color_pages: '' } : undefined,
          uploadedFileData: {
            file_id: file.file_id,
            original_name: file.file_name,
            mime_type: file.mime_type,
            file_size: file.file_size,
            page_count: file.page_count,
          },
          extraFiles: [],
        })
      );
    } catch (e) {
      console.warn('Could not prepare the file for printing:', e);
    }
    onStartPrintNew();
  };

  const deleteFile = async (file: MyFile) => {
    setDeleting(true);
    setError('');
    try {
      const res = await apiFetch(`/api/files/${encodeURIComponent(file.file_id)}`, { method: 'DELETE', headers: authHeaders() });
      const data = await res.json().catch(() => ({} as any));
      if (!res.ok) throw new Error(data.error || 'Could not delete the file. Please try again.');
      setFiles((prev) => (prev || []).filter((f) => f.file_id !== file.file_id));
      setNotice(`"${file.file_name}" was deleted.`);
      setTimeout(() => setNotice(''), 4000);
      onRefreshOrders?.();
    } catch (e: any) {
      setError(e?.message || 'Could not delete the file. Please try again.');
    } finally {
      setDeleting(false);
      setConfirmDelete(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-sm flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-lg sm:text-xl font-black text-slate-900 tracking-tight">My Files</h2>
          <p className="text-xs text-slate-500 mt-0.5">Your files stay here until you delete them.</p>
        </div>
        <button
          type="button"
          onClick={load}
          aria-label="Refresh files"
          className="p-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl transition-colors cursor-pointer shrink-0"
        >
          <RefreshCw className="w-4 h-4" />
        </button>
      </div>

      {notice && (
        <p role="status" className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-900 text-sm font-semibold rounded-xl break-words">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="p-3 bg-rose-50 border border-rose-200 text-rose-800 text-sm font-semibold rounded-xl">
          {error}
        </p>
      )}

      {files === null ? (
        !error && <p className="py-10 text-center text-sm text-slate-500">Loading your files…</p>
      ) : files.length === 0 ? (
        <div className="bg-[#FFF5E1]/90 rounded-3xl border border-[#C48B28]/30 p-8 sm:p-12 text-center shadow-sm">
          <HardDrive className="w-8 h-8 text-[#C48B28] mx-auto mb-3" />
          <h3 className="text-base sm:text-lg font-bold text-[#422C09] mb-1">No files yet</h3>
          <p className="text-sm text-[#5A3C0B]/80 mb-5">Files you print will be saved here.</p>
          <button
            type="button"
            onClick={onStartPrintNew}
            className="btn-smooth btn-dual-shimmer px-6 py-3 text-[#FFF5E1] font-bold text-sm rounded-xl inline-flex items-center gap-2 cursor-pointer"
          >
            <Plus className="w-4 h-4" /> Upload Document
          </button>
        </div>
      ) : (
        files.map((file) => (
          <div
            key={file.file_id}
            className="bg-white rounded-2xl border border-[#C48B28]/30 p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4"
          >
            <div className="min-w-0 space-y-1">
              <p className="font-bold text-sm sm:text-base text-slate-900 truncate" title={file.file_name}>
                {file.file_name}
              </p>
              <p className="text-xs text-slate-500">
                {file.page_count} {file.page_count === 1 ? 'page' : 'pages'} • {sizeLabel(file.file_size)} •{' '}
                {new Date(file.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}
                {file.order_id ? ` • Order #${file.order_id}` : ''}
              </p>
              {file.saved ? (
                <p className="text-xs font-semibold text-emerald-700 flex items-center gap-1">
                  <Check className="w-3.5 h-3.5" /> {file.printing ? 'Saved. You can delete it once your order is ready.' : 'Saved'}
                </p>
              ) : (
                <p className="text-xs font-semibold text-amber-800">Not paid yet. Pay for the order to keep this file.</p>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => printAgain(file)}
                className="flex-1 md:flex-none px-4 py-2.5 bg-[#FFF5E1] hover:bg-[#FDF6E8] text-[#422C09] text-xs font-bold rounded-xl border border-[#C48B28]/40 flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Printer className="w-4 h-4" /> Print again
              </button>
              <button
                type="button"
                disabled={file.printing}
                onClick={() => setConfirmDelete(file)}
                className="flex-1 md:flex-none px-4 py-2.5 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-bold rounded-xl border border-rose-200 flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <Trash2 className="w-4 h-4" /> Delete
              </button>
            </div>
          </div>
        ))
      )}

      {confirmDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm">
          <div role="dialog" aria-modal="true" aria-label="Delete file" className="bg-white w-full max-w-sm rounded-3xl shadow-2xl p-6 text-center">
            <h3 className="text-lg font-black text-slate-900 mb-2">Delete this file?</h3>
            <p className="text-sm text-slate-600 break-words mb-5">
              <strong>{confirmDelete.file_name}</strong> will be deleted permanently. This can't be undone.
            </p>
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => setConfirmDelete(null)}
                disabled={deleting}
                className="w-1/2 py-2.5 border border-slate-300 hover:bg-slate-100 text-slate-700 text-sm font-bold rounded-xl cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => deleteFile(confirmDelete)}
                disabled={deleting}
                className="w-1/2 py-2.5 bg-rose-600 hover:bg-rose-700 text-white text-sm font-bold rounded-xl cursor-pointer disabled:opacity-60"
              >
                {deleting ? 'Deleting…' : 'Delete'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
