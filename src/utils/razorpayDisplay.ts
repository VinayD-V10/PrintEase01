/**
 * Razorpay Checkout layout.
 * On a phone, show the installed UPI apps (Google Pay, PhonePe, Paytm, BHIM…) first, so one tap opens the app.
 * On a computer no UPI app can open, so Razorpay's normal layout (UPI QR first) is kept.
 */
export function isPhoneBrowser(): boolean {
  return /android|iphone|ipad|ipod/i.test((typeof navigator !== 'undefined' && navigator.userAgent) || '');
}

export function razorpayCheckoutConfig(): Record<string, any> | undefined {
  if (!isPhoneBrowser()) return undefined;
  return {
    display: {
      blocks: {
        upi_apps: {
          name: 'Pay with UPI app',
          instruments: [{ method: 'upi', flows: ['intent'] }],
        },
      },
      sequence: ['block.upi_apps'],
      preferences: { show_default_blocks: true },
    },
  };
}

/** Customer details saved at login, used to pre-fill Razorpay so it does not ask again. */
export function savedCustomerPrefill(): { name?: string; email?: string; contact?: string } {
  try {
    const u = JSON.parse(localStorage.getItem('printease_current_user') || 'null');
    if (!u) return {};
    const digits = String(u.phone || '').replace(/\D/g, '');
    return {
      name: u.name || undefined,
      email: u.email || undefined,
      contact: digits.length >= 10 ? digits.slice(-10) : undefined,
    };
  } catch {
    return {};
  }
}
