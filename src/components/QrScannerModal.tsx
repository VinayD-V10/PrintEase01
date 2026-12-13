import React, { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';

/**
 * Camera QR scanner (owner's phone/laptop camera). Uses the browser's built-in
 * BarcodeDetector when available, otherwise the jsQR library (loaded only when needed).
 */
export const QrScannerModal: React.FC<{ onResult: (text: string) => void; onClose: () => void }> = ({
  onResult,
  onClose,
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let stopped = false;
    let raf = 0;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    const start = async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          setError('This browser cannot open the camera. Type the Order ID instead.');
          return;
        }
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
        if (stopped) return;
        const video = videoRef.current!;
        video.srcObject = stream;
        await video.play();

        const Detector = (window as any).BarcodeDetector;
        let detector: any = null;
        if (Detector) {
          try {
            detector = new Detector({ formats: ['qr_code'] });
          } catch {
            detector = null;
          }
        }
        const jsQR = detector ? null : (await import('jsqr')).default;

        const tick = async () => {
          if (stopped) return;
          const v = videoRef.current;
          if (v && v.readyState >= 2 && v.videoWidth > 0) {
            try {
              if (detector) {
                const codes = await detector.detect(v);
                if (codes?.[0]?.rawValue) {
                  onResult(codes[0].rawValue);
                  return;
                }
              } else if (jsQR && ctx) {
                const w = Math.min(640, v.videoWidth);
                const h = Math.round((v.videoHeight / v.videoWidth) * w);
                canvas.width = w;
                canvas.height = h;
                ctx.drawImage(v, 0, 0, w, h);
                const img = ctx.getImageData(0, 0, w, h);
                const code = jsQR(img.data, w, h, { inversionAttempts: 'dontInvert' });
                if (code?.data) {
                  onResult(code.data);
                  return;
                }
              }
            } catch {
              // keep scanning
            }
          }
          raf = window.setTimeout(() => requestAnimationFrame(tick), 150) as unknown as number;
        };
        tick();
      } catch (e: any) {
        setError(
          e?.name === 'NotAllowedError'
            ? 'Camera permission was blocked. Allow the camera for this site, or type the Order ID.'
            : 'Could not open the camera. Type the Order ID instead.'
        );
      }
    };
    start();

    return () => {
      stopped = true;
      clearTimeout(raf);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [onResult]);

  return (
    <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Scan pickup QR code">
      <div className="bg-white rounded-3xl p-4 w-full max-w-md space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-black text-slate-900">Scan the student's pickup QR</h3>
          <button type="button" onClick={onClose} className="p-2 rounded-lg hover:bg-slate-100 cursor-pointer" aria-label="Close scanner">
            <X className="w-5 h-5" />
          </button>
        </div>
        {error ? (
          <p className="text-sm font-semibold text-red-600">{error}</p>
        ) : (
          <div className="relative rounded-2xl overflow-hidden bg-black aspect-square">
            <video ref={videoRef} className="w-full h-full object-cover" muted playsInline />
            <div className="absolute inset-10 border-4 border-white/80 rounded-2xl pointer-events-none" />
          </div>
        )}
        <p className="text-[11px] text-slate-500">Hold the QR code inside the box. It scans by itself.</p>
      </div>
    </div>
  );
};
