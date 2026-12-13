/**
 * Pickup QR codes.
 * The QR holds a link like https://printease01.vercel.app/?pickup=PEABCD1234-4821
 * - The shop's in-app scanner reads it directly.
 * - If the owner scans it with the normal phone camera, the link opens PrintEase
 *   straight on the pickup counter screen (only for the logged-in owner).
 */
export const PICKUP_PARAM = 'pickup';

export function buildPickupLink(orderId: string, pickupCode: string, origin = window.location.origin): string {
  return `${origin}/?${PICKUP_PARAM}=${encodeURIComponent(`${orderId}-${pickupCode}`)}`;
}

/** Reads "PEABCD1234-4821" from a scanned link or plain text. Returns null if it isn't a PrintEase pickup code. */
export function parsePickupPayload(text: string): { orderId: string; pickupCode: string } | null {
  let value = String(text || '').trim();
  try {
    const url = new URL(value);
    value = url.searchParams.get(PICKUP_PARAM) || '';
  } catch {
    // not a link: treat as plain "ORDER-CODE"
  }
  const m = /^#?([A-Za-z0-9_]{2,40})-(\d{4,8})$/.exec(value.trim());
  return m ? { orderId: m[1].toUpperCase(), pickupCode: m[2] } : null;
}
