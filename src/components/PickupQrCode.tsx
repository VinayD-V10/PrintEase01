import React, { useMemo } from 'react';
import qrcode from 'qrcode-generator';
import { buildPickupLink } from '../utils/pickupQr';

/** Real, scannable pickup QR code for the counter. */
export const PickupQrCode: React.FC<{ orderId: string; pickupCode: string; size?: number }> = ({
  orderId,
  pickupCode,
  size = 128,
}) => {
  const svg = useMemo(() => {
    if (!orderId || !pickupCode) return '';
    const qr = qrcode(0, 'M');
    qr.addData(buildPickupLink(orderId, pickupCode));
    qr.make();
    // Library output contains only rects/paths it generated itself (no user HTML)
    return qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
  }, [orderId, pickupCode]);

  if (!svg) return null;
  return (
    <div
      role="img"
      aria-label={`Pickup QR code for order ${orderId}`}
      style={{ width: size, height: size }}
      className="bg-white rounded-lg [&>svg]:w-full [&>svg]:h-full"
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
};
