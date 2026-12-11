import React, { useState, useEffect } from 'react';
import {
  Store,
  X,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Moon,
  Sun,
  Loader2,
  AlertCircle,
} from 'lucide-react';
import { ShopStatusInfo, ShopMode } from '../types/printease';
import { StatusBlinkDot } from './StatusBlinkDot';

interface Props {
  currentStatus: ShopStatusInfo;
  onClose: () => void;
  onUpdateStatus: (updated: Partial<ShopStatusInfo>) => Promise<void>;
}

function getFriendlyModeLabel(mode?: ShopMode): string {
  if (mode === 'FORCE_OPEN') return 'Always Open';
  if (mode === 'FORCE_CLOSED') return 'Closed Now';
  return 'Daily Hours';
}

export const ShopStatusControlModal: React.FC<Props> = ({
  currentStatus,
  onClose,
  onUpdateStatus,
}) => {
  const [mode, setMode] = useState<ShopMode>(currentStatus.mode || 'AUTO');
  const [openingTime, setOpeningTime] = useState(currentStatus.opening_time || '09:00');
  const [closingTime, setClosingTime] = useState(currentStatus.closing_time || '20:00');
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  // Confirmation dialog state
  const [confirmAction, setConfirmAction] = useState<'OPEN' | 'CLOSE' | null>(null);

  useEffect(() => {
    setMode(currentStatus.mode || 'AUTO');
    setOpeningTime(currentStatus.opening_time || '09:00');
    setClosingTime(currentStatus.closing_time || '20:00');
  }, [currentStatus.mode, currentStatus.opening_time, currentStatus.closing_time]);

  const isOpen = currentStatus.status === 'OPEN' && currentStatus.accepting_orders !== false;

  const handleConfirmCloseShop = async () => {
    setIsSaving(true);
    setSaveError(null);
    try {
      await onUpdateStatus({
        status: 'CLOSED',
        mode: 'FORCE_CLOSED',
        accepting_orders: false,
        message: 'Shop is closed right now. New orders are paused.',
        opening_time: openingTime,
        closing_time: closingTime,
      });
      setConfirmAction(null);
      onClose();
    } catch (err: any) {
      setConfirmAction(null);
      setSaveError(err?.message || 'Could not update shop status. Please try again.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleConfirmOpenShop = async () => {
    setIsSaving(true);
    setSaveError(null);
    try {
      await onUpdateStatus({
        status: 'OPEN',
        mode: 'FORCE_OPEN',
        accepting_orders: true,
        message: 'Shop is open and ready for print orders.',
        opening_time: openingTime,
        closing_time: closingTime,
      });
      setConfirmAction(null);
      onClose();
    } catch (err: any) {
      setConfirmAction(null);
      setSaveError(err?.message || 'Could not update shop status. Please try again.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveSchedule = async () => {
    setIsSaving(true);
    setSaveError(null);
    try {
      const payload: Partial<ShopStatusInfo> = {
        mode,
        opening_time: openingTime,
        closing_time: closingTime,
      };
      if (mode === 'FORCE_CLOSED') {
        payload.status = 'CLOSED';
        payload.accepting_orders = false;
      } else if (mode === 'FORCE_OPEN') {
        payload.status = 'OPEN';
        payload.accepting_orders = true;
      }
      await onUpdateStatus(payload);
      onClose();
    } catch (err: any) {
      setSaveError(err?.message || 'Could not save shop hours. Please try again.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm animate-fade-in">
      <div className="relative bg-white w-full max-w-lg max-h-[92dvh] overflow-y-auto rounded-3xl shadow-2xl border border-slate-200 flex flex-col">
        {/* Header */}
        <div className="p-5 sm:p-6 bg-gradient-to-r from-[#FFF5E1] via-[#FDF5E6] to-[#FCECCF] text-[#422C09] flex items-center justify-between border-b border-[#C48B28]/30">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#C48B28]/20 text-[#C48B28] flex items-center justify-center font-bold">
              <Store className="w-5 h-5" />
            </div>
            <div>
              <span className="text-[10px] font-black uppercase tracking-wider text-[#C48B28] block">
                Shop Settings
              </span>
              <h3 className="text-lg sm:text-xl font-black tracking-tight text-[#422C09]">
                Open or Close Shop
              </h3>
            </div>
          </div>

          <button
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-[#422C09] rounded-lg transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content */}
        <div className="p-5 sm:p-6 space-y-5">
          {saveError && (
            <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs font-semibold text-rose-700 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
              <span>{saveError}</span>
            </div>
          )}

          {/* Current Live Status Display */}
          <div
            className={`p-4 rounded-2xl border-2 flex items-center justify-between gap-4 ${
              isOpen
                ? 'bg-emerald-50 border-emerald-300 text-emerald-950'
                : 'bg-rose-50 border-rose-300 text-rose-950'
            }`}
          >
            <div className="flex items-center gap-3">
              <div
                className={`w-10 h-10 rounded-xl flex items-center justify-center font-bold border shrink-0 ${
                  isOpen ? 'bg-emerald-100 text-emerald-700 border-emerald-300' : 'bg-rose-100 text-rose-700 border-rose-300'
                }`}
              >
                {isOpen ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
              </div>
              <div>
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block">
                  Shop Status
                </span>
                <span className="text-lg font-black tracking-tight flex items-center gap-2 mt-0.5">
                  <StatusBlinkDot isOpen={isOpen} size="lg" />
                  <span>{isOpen ? 'Shop Open' : 'Shop Closed'}</span>
                </span>
                <span className="text-xs text-slate-600 mt-0.5 block">
                  {isOpen
                    ? 'Customers can place orders and pay.'
                    : 'New orders and payments are paused.'}
                </span>
              </div>
            </div>

            <div className="text-right text-xs shrink-0">
              <span className="font-bold block text-slate-600 mb-1">Setting</span>
              <span className="px-2.5 py-1 rounded-lg bg-white border border-slate-200 text-slate-800 text-[11px] font-bold whitespace-nowrap">
                {getFriendlyModeLabel(currentStatus.mode)}
              </span>
            </div>
          </div>

          {/* Quick Switch */}
          <div>
            <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-2">
              Quick Switch
            </label>
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                disabled={isSaving}
                onClick={() => setConfirmAction('OPEN')}
                className={`py-3 px-4 rounded-2xl font-black text-xs sm:text-sm flex items-center justify-center gap-2 border-2 transition-all cursor-pointer ${
                  isOpen
                    ? 'bg-emerald-50 border-emerald-300 text-emerald-800 opacity-80'
                    : 'bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border-emerald-400 shadow-xs'
                }`}
              >
                <StatusBlinkDot isOpen={true} size="sm" />
                <span>Open Shop</span>
              </button>

              <button
                type="button"
                disabled={isSaving}
                onClick={() => setConfirmAction('CLOSE')}
                className={`py-3 px-4 rounded-2xl font-black text-xs sm:text-sm flex items-center justify-center gap-2 border-2 transition-all cursor-pointer ${
                  !isOpen
                    ? 'bg-rose-50 border-rose-300 text-rose-800 opacity-80'
                    : 'bg-rose-50 hover:bg-rose-100 text-rose-700 border-rose-400 shadow-xs'
                }`}
              >
                <StatusBlinkDot isOpen={false} size="sm" />
                <span>Close Shop</span>
              </button>
            </div>
          </div>

          {/* Daily Shop Hours */}
          <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-[#C48B28]" />
                <span className="text-xs font-extrabold text-slate-900 uppercase tracking-wider">
                  Daily Shop Hours
                </span>
              </div>
              <span className="text-[10px] text-slate-500 font-semibold">
                India Time (IST)
              </span>
            </div>

            {/* How Shop Opens */}
            <div className="space-y-2">
              <span className="text-xs font-semibold text-slate-600 block">How Shop Opens:</span>
              <div className="grid grid-cols-3 gap-2 text-xs">
                <label
                  className={`p-2.5 rounded-xl border flex flex-col items-center justify-center gap-1 cursor-pointer transition-colors text-center ${
                    mode === 'AUTO'
                      ? 'bg-[#C48B28]/15 border-[#C48B28] text-[#422C09] font-bold'
                      : 'bg-white border-slate-200 text-slate-600'
                  }`}
                >
                  <input
                    type="radio"
                    name="shopMode"
                    value="AUTO"
                    checked={mode === 'AUTO'}
                    onChange={() => setMode('AUTO')}
                    className="sr-only"
                  />
                  <span>Auto Hours</span>
                  <span className="text-[10px] text-slate-500">By daily time</span>
                </label>

                <label
                  className={`p-2.5 rounded-xl border flex flex-col items-center justify-center gap-1 cursor-pointer transition-colors text-center ${
                    mode === 'FORCE_OPEN'
                      ? 'bg-emerald-50 border-emerald-600 text-emerald-900 font-bold'
                      : 'bg-white border-slate-200 text-slate-600'
                  }`}
                >
                  <input
                    type="radio"
                    name="shopMode"
                    value="FORCE_OPEN"
                    checked={mode === 'FORCE_OPEN'}
                    onChange={() => setMode('FORCE_OPEN')}
                    className="sr-only"
                  />
                  <span className="flex items-center gap-1.5">
                    <StatusBlinkDot isOpen={true} size="sm" />
                    <span>Always Open</span>
                  </span>
                  <span className="text-[10px] text-slate-500">Stay open</span>
                </label>

                <label
                  className={`p-2.5 rounded-xl border flex flex-col items-center justify-center gap-1 cursor-pointer transition-colors text-center ${
                    mode === 'FORCE_CLOSED'
                      ? 'bg-rose-50 border-rose-600 text-rose-900 font-bold'
                      : 'bg-white border-slate-200 text-slate-600'
                  }`}
                >
                  <input
                    type="radio"
                    name="shopMode"
                    value="FORCE_CLOSED"
                    checked={mode === 'FORCE_CLOSED'}
                    onChange={() => setMode('FORCE_CLOSED')}
                    className="sr-only"
                  />
                  <span className="flex items-center gap-1.5">
                    <StatusBlinkDot isOpen={false} size="sm" />
                    <span>Closed Now</span>
                  </span>
                  <span className="text-[10px] text-slate-500">Pause orders</span>
                </label>
              </div>
            </div>

            {/* Time inputs */}
            <div className="grid grid-cols-2 gap-3 pt-1">
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Opens At
                </label>
                <input
                  type="time"
                  value={openingTime}
                  onChange={(e) => setOpeningTime(e.target.value)}
                  className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs font-mono font-bold text-slate-900"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Closes At
                </label>
                <input
                  type="time"
                  value={closingTime}
                  onChange={(e) => setClosingTime(e.target.value)}
                  className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs font-mono font-bold text-slate-900"
                />
              </div>
            </div>

            <button
              type="button"
              disabled={isSaving}
              onClick={handleSaveSchedule}
              className="w-full py-2.5 btn-smooth btn-dual-shimmer text-[#FFF5E1] text-xs font-black rounded-xl transition-all shadow-md flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Save Shop Hours'}
            </button>
          </div>
        </div>

        {/* Confirmation Overlay when clicking CLOSE SHOP */}
        {confirmAction === 'CLOSE' && (
          <div className="absolute inset-0 z-20 bg-slate-950/85 backdrop-blur-xs flex items-center justify-center p-6 animate-fade-in text-center">
            <div className="bg-white rounded-3xl p-6 max-w-sm w-full shadow-2xl border border-rose-300">
              <div className="w-12 h-12 rounded-2xl bg-rose-100 text-rose-600 flex items-center justify-center mx-auto mb-3">
                <AlertTriangle className="w-6 h-6 text-rose-600" />
              </div>

              <h4 className="text-lg font-black text-slate-900">
                Close the shop now?
              </h4>

              <p className="text-xs text-slate-600 mt-2">
                Customers will see the shop as Closed and will not be able to pay for new orders until you open again.
              </p>

              <div className="flex items-center gap-2 mt-6">
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={() => setConfirmAction(null)}
                  className="w-1/2 py-2.5 border border-slate-300 hover:bg-slate-100 text-slate-700 text-xs font-bold rounded-xl transition-colors cursor-pointer"
                >
                  Cancel
                </button>

                <button
                  type="button"
                  disabled={isSaving}
                  onClick={handleConfirmCloseShop}
                  className="w-1/2 py-2.5 bg-rose-600 hover:bg-rose-700 text-white text-xs font-black rounded-xl shadow-xs transition-all flex items-center justify-center gap-1 cursor-pointer disabled:opacity-50"
                >
                  {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Yes, Close Shop'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Confirmation Overlay when clicking OPEN SHOP */}
        {confirmAction === 'OPEN' && (
          <div className="absolute inset-0 z-20 bg-slate-950/85 backdrop-blur-xs flex items-center justify-center p-6 animate-fade-in text-center">
            <div className="bg-white rounded-3xl p-6 max-w-sm w-full shadow-2xl border border-emerald-300">
              <div className="w-12 h-12 rounded-2xl bg-emerald-100 text-emerald-600 flex items-center justify-center mx-auto mb-3">
                <CheckCircle2 className="w-6 h-6 text-emerald-600" />
              </div>

              <h4 className="text-lg font-black text-slate-900">
                Open the shop now?
              </h4>

              <p className="text-xs text-slate-600 mt-2">
                Customers will see the shop as Open and can upload files and pay for print orders right away.
              </p>

              <div className="flex items-center gap-2 mt-6">
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={() => setConfirmAction(null)}
                  className="w-1/2 py-2.5 border border-slate-300 hover:bg-slate-100 text-slate-700 text-xs font-bold rounded-xl transition-colors cursor-pointer"
                >
                  Cancel
                </button>

                <button
                  type="button"
                  disabled={isSaving}
                  onClick={handleConfirmOpenShop}
                  className="w-1/2 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black rounded-xl shadow-xs transition-all flex items-center justify-center gap-1 cursor-pointer disabled:opacity-50"
                >
                  {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Yes, Open Shop'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
