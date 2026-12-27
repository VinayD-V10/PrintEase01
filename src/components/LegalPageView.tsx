import React from 'react';
import { BrandLogo } from './BrandLogo';
import {
  Printer,
  ArrowLeft,
  ShieldCheck,
  FileText,
  RotateCcw,
  Phone,
  Mail,
  MapPin,
  Clock,
} from 'lucide-react';
import { SHOP_INFO } from '../config/shop';
import type { LegalPageId } from '../config/legalRoutes';

interface LegalPageViewProps {
  page: LegalPageId;
  onSelectPage: (page: LegalPageId) => void;
  onBack: () => void;
  isLoggedIn: boolean;
}

const NAV_ITEMS: { id: LegalPageId; label: string; icon: React.ReactNode }[] = [
  { id: 'privacy', label: 'Privacy Policy', icon: <ShieldCheck className="w-4 h-4" /> },
  { id: 'terms', label: 'Terms & Conditions', icon: <FileText className="w-4 h-4" /> },
  { id: 'refund', label: 'Refund & Cancellation', icon: <RotateCcw className="w-4 h-4" /> },
  { id: 'contact', label: 'Contact Us', icon: <Phone className="w-4 h-4" /> },
];

export const LegalPageView: React.FC<LegalPageViewProps> = ({
  page,
  onSelectPage,
  onBack,
  isLoggedIn,
}) => {
  return (
    <div className="min-h-dvh bg-[#FFF5E1] text-[#422C09] flex flex-col antialiased selection:bg-[#5A3C0B] selection:text-[#FFF5E1]">
      {/* Header matching PrintEase navbar palette */}
      <header className="sticky top-0 z-30 bg-[#422C09] text-[#FFF5E1] border-b border-[#C48B28]/30 shadow-md">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onBack}
            className="flex items-center gap-2.5 text-left cursor-pointer group"
          >
            <BrandLogo className="w-9 h-9 rounded-xl shadow-sm ring-1 ring-[#C48B28]/50 shrink-0" />
            <div>
              <span className="text-base font-black tracking-tight text-[#FFF5E1] block leading-none">
                Print<span className="text-[#EBC176]">Ease</span>
              </span>
              <span className="text-[11px] text-[#FFF5E1]/70 font-medium">
                {SHOP_INFO.address}
              </span>
            </div>
          </button>

          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#C48B28] hover:bg-[#A9741D] text-[#FFF5E1] text-xs font-bold transition-colors shadow-sm cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>{isLoggedIn ? 'Back to App' : 'Back to Login'}</span>
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-4xl w-full mx-auto px-4 sm:px-6 py-8">
        {/* Page Switcher */}
        <nav
          aria-label="Legal and contact pages"
          className="flex flex-wrap gap-2 mb-6"
        >
          {NAV_ITEMS.map((item) => {
            const active = item.id === page;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectPage(item.id)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                  active
                    ? 'bg-[#422C09] text-[#FFF5E1] border-[#422C09] shadow-sm'
                    : 'bg-white text-[#5A3C0B] border-[#C48B28]/30 hover:border-[#C48B28] hover:bg-[#FFF9ED]'
                }`}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Card Container */}
        <article className="bg-white rounded-3xl border border-[#C48B28]/25 shadow-xl shadow-[#422C09]/5 overflow-hidden">
          {page === 'privacy' && (
            <>
              <div className="px-6 sm:px-8 py-6 bg-gradient-to-r from-[#422C09] via-[#5A3C0B] to-[#422C09] text-[#FFF5E1] border-b border-[#C48B28]/30">
                <div className="flex items-center gap-2 text-[#EBC176] text-xs font-bold uppercase tracking-wider mb-1">
                  <ShieldCheck className="w-4 h-4" />
                  <span>{SHOP_INFO.name} Legal</span>
                </div>
                <h1 className="text-2xl sm:text-3xl font-black tracking-tight">Privacy Policy</h1>
                <p className="text-xs sm:text-sm text-[#FFF5E1]/80 mt-1">
                  How {SHOP_INFO.name} ({SHOP_INFO.address}) collects, uses, and protects your information.
                </p>
              </div>

              <div className="px-6 sm:px-8 py-7 space-y-6 text-sm text-[#422C09]/90 leading-relaxed">
                <section className="space-y-2">
                  <h2 className="text-base font-extrabold text-[#422C09]">1. Information We Collect</h2>
                  <p>
                    When you create an account or place a print order on {SHOP_INFO.name}, we collect only the details needed to process and hand over your prints:
                  </p>
                  <ul className="list-disc pl-5 space-y-1 text-[#5A3C0B]">
                    <li><strong>Account &amp; Contact Details:</strong> Your name, email address, and phone number.</li>
                    <li><strong>Uploaded Documents:</strong> PDF, image, Word, or text files you upload for printing, along with your print settings (paper size, color/B&amp;W, binding, copies).</li>
                    <li><strong>Order &amp; Payment Records:</strong> Order ID, print specifications, payment status, and Razorpay transaction reference / UTR number.</li>
                  </ul>
                </section>

                <section className="space-y-2">
                  <h2 className="text-base font-extrabold text-[#422C09]">2. Document Storage &amp; Deletion</h2>
                  <p>
                    Your uploaded files are stored in private cloud storage strictly so our counter team can print your order. Documents from paid orders stay in your <strong>My Files</strong> page <strong>until you delete them</strong>, which you can do there yourself once your order is ready. The shop can open them only while your order is in its order list (up to 7 days). Files that are never paid for are deleted automatically after about a day. Your documents are never shared with any third party.
                  </p>
                </section>

                <section className="space-y-2">
                  <h2 className="text-base font-extrabold text-[#422C09]">3. Payment Security (Razorpay)</h2>
                  <p>
                    All online payments (UPI, debit/credit cards, net banking, and wallets) are processed securely through <strong>Razorpay</strong>. {SHOP_INFO.name} never sees or stores your UPI PIN, card number, CVV, or banking passwords. We only receive payment confirmation, payment method, and transaction reference IDs to verify your order.
                  </p>
                </section>

                <section className="space-y-2">
                  <h2 className="text-base font-extrabold text-[#422C09]">4. How We Use Your Data</h2>
                  <ul className="list-disc pl-5 space-y-1 text-[#5A3C0B]">
                    <li>To verify your login via email OTP or password.</li>
                    <li>To print your uploaded documents and verify pickup at the counter.</li>
                    <li>To send order status alerts, pickup notifications, and digital receipts.</li>
                    <li><strong>We never sell, rent, or trade your personal data or documents</strong> to advertisers or outside companies.</li>
                  </ul>
                </section>

                <section className="space-y-2">
                  <h2 className="text-base font-extrabold text-[#422C09]">5. Contact for Privacy Requests</h2>
                  <p>
                    If you want your account or uploaded files deleted earlier, or have any privacy questions, contact {SHOP_INFO.name} at{' '}
                    <a href={`mailto:${SHOP_INFO.email}`} className="font-bold text-[#C48B28] hover:underline">
                      {SHOP_INFO.email}
                    </a>{' '}
                    or call{' '}
                    <a href={`tel:${SHOP_INFO.phone}`} className="font-bold text-[#C48B28] hover:underline">
                      {SHOP_INFO.phone}
                    </a>
                    .
                  </p>
                </section>
              </div>
            </>
          )}

          {page === 'terms' && (
            <>
              <div className="px-6 sm:px-8 py-6 bg-gradient-to-r from-[#422C09] via-[#5A3C0B] to-[#422C09] text-[#FFF5E1] border-b border-[#C48B28]/30">
                <div className="flex items-center gap-2 text-[#EBC176] text-xs font-bold uppercase tracking-wider mb-1">
                  <FileText className="w-4 h-4" />
                  <span>{SHOP_INFO.name} Legal</span>
                </div>
                <h1 className="text-2xl sm:text-3xl font-black tracking-tight">Terms &amp; Conditions</h1>
                <p className="text-xs sm:text-sm text-[#FFF5E1]/80 mt-1">
                  Terms governing the use of {SHOP_INFO.name} online document printing services at {SHOP_INFO.address}.
                </p>
              </div>

              <div className="px-6 sm:px-8 py-7 space-y-6 text-sm text-[#422C09]/90 leading-relaxed">
                <section className="space-y-2">
                  <h2 className="text-base font-extrabold text-[#422C09]">1. Service Overview</h2>
                  <p>
                    {SHOP_INFO.name} provides online document upload, print configuration, digital payment, and counter pickup services at <strong>{SHOP_INFO.address}</strong> ({SHOP_INFO.openingHours}). By placing an order, you agree to these terms.
                  </p>
                </section>

                <section className="space-y-2">
                  <h2 className="text-base font-extrabold text-[#422C09]">2. Pricing &amp; Payment</h2>
                  <ul className="list-disc pl-5 space-y-1 text-[#5A3C0B]">
                    <li>Order prices are calculated automatically by our server based on verified page count, print color, single/double-sided selection, paper size, copies, binding, and lamination.</li>
                    <li>Prices are locked when you review your order and must be paid online via Razorpay or your PrintEase Wallet before printing begins.</li>
                    <li>All prices are displayed in Indian Rupees (INR ₹).</li>
                  </ul>
                </section>

                <section className="space-y-2">
                  <h2 className="text-base font-extrabold text-[#422C09]">3. Document Content &amp; Responsibility</h2>
                  <p>
                    You are solely responsible for the files you upload. You confirm that you have the legal right to print the documents and agree not to upload unlawful, offensive, forged, or copyright-infringing material. Please double-check your PDF formatting, page count, and print options before paying.
                  </p>
                </section>

                <section className="space-y-2">
                  <h2 className="text-base font-extrabold text-[#422C09]">4. Order Pickup &amp; File Retention</h2>
                  <ul className="list-disc pl-5 space-y-1 text-[#5A3C0B]">
                    <li>Once your order status changes to <strong>Ready for Pickup</strong>, collect your printed documents at <strong>{SHOP_INFO.address}</strong> by showing your Order ID or Pickup Code.</li>
                    <li>Files from paid orders stay in <strong>My Files</strong> until you delete them. The shop's copy of the order is removed after <strong>7 days</strong>. Unpaid files are deleted after about a day.</li>
                    <li>Orders placed outside shop hours or when the shop is marked closed are not accepted until the shop reopens.</li>
                  </ul>
                </section>

                <section className="space-y-2">
                  <h2 className="text-base font-extrabold text-[#422C09]">5. Governing Law</h2>
                  <p>
                    These terms are governed by the laws of India. For any disputes or support queries, please reach out to us first via our Contact Us page so we can resolve the issue quickly at the campus counter.
                  </p>
                </section>
              </div>
            </>
          )}

          {page === 'refund' && (
            <>
              <div className="px-6 sm:px-8 py-6 bg-gradient-to-r from-[#422C09] via-[#5A3C0B] to-[#422C09] text-[#FFF5E1] border-b border-[#C48B28]/30">
                <div className="flex items-center gap-2 text-[#EBC176] text-xs font-bold uppercase tracking-wider mb-1">
                  <RotateCcw className="w-4 h-4" />
                  <span>{SHOP_INFO.name} Policy</span>
                </div>
                <h1 className="text-2xl sm:text-3xl font-black tracking-tight">Refund &amp; Cancellation Policy</h1>
                <p className="text-xs sm:text-sm text-[#FFF5E1]/80 mt-1">
                  Clear rules for cancelling a print order and receiving refunds at {SHOP_INFO.name}.
                </p>
              </div>

              <div className="px-6 sm:px-8 py-7 space-y-6 text-sm text-[#422C09]/90 leading-relaxed">
                <section className="p-4 rounded-2xl bg-[#FFF9ED] border border-[#C48B28]/30 space-y-1.5">
                  <h2 className="text-sm font-extrabold text-[#422C09]">Summary</h2>
                  <p className="text-[#5A3C0B]">
                    <strong>Full refund</strong> if an order is cancelled before printing starts. <strong>No refund</strong> once printing has started or completed. Approved refunds are processed within <strong>5–7 working days</strong> to the original payment method.
                  </p>
                </section>

                <section className="space-y-2">
                  <h2 className="text-base font-extrabold text-[#422C09]">1. Cancellation Before Printing Starts</h2>
                  <p>
                    If you placed an order by mistake and printing has <strong>not yet started</strong> (order status is still Paid / Queued), contact our counter immediately with your Order ID. We will cancel the job and issue a <strong>100% full refund</strong>.
                  </p>
                </section>

                <section className="space-y-2">
                  <h2 className="text-base font-extrabold text-[#422C09]">2. After Printing Starts</h2>
                  <p>
                    Because printed documents are custom-made from your uploaded file and specifications, <strong>orders cannot be cancelled or refunded once printing has started or completed</strong>. Please verify your file, page count, color mode, and binding choices before completing payment.
                  </p>
                </section>

                <section className="space-y-2">
                  <h2 className="text-base font-extrabold text-[#422C09]">3. Print Defects or Failed / Duplicate Payments</h2>
                  <ul className="list-disc pl-5 space-y-1 text-[#5A3C0B]">
                    <li><strong>Shop Printing Error:</strong> If there is a printer defect (ink smudge, missing pages, wrong binding/color compared to your order), show the print at the counter for a <strong>free reprint</strong> or a refund for the affected portion.</li>
                    <li><strong>Duplicate or Failed Payment:</strong> If an amount is debited from your UPI/bank account but no order is confirmed, share your Order ID and UTR / Razorpay Payment ID with us. Verified duplicate or failed charges are refunded in full.</li>
                  </ul>
                </section>

                <section className="space-y-2">
                  <h2 className="text-base font-extrabold text-[#422C09]">4. Refund Processing Time</h2>
                  <p>
                    All approved refunds are initiated through Razorpay (or credited back to your PrintEase Wallet if paid via wallet) and typically reflect in your <strong>original payment method within 5–7 working days</strong>, depending on your bank or UPI provider.
                  </p>
                </section>

                <section className="space-y-2">
                  <h2 className="text-base font-extrabold text-[#422C09]">5. How to Request a Cancellation or Refund</h2>
                  <p>
                    Call us at{' '}
                    <a href={`tel:${SHOP_INFO.phone}`} className="font-bold text-[#C48B28] hover:underline">
                      {SHOP_INFO.phone}
                    </a>
                    , email{' '}
                    <a href={`mailto:${SHOP_INFO.email}`} className="font-bold text-[#C48B28] hover:underline">
                      {SHOP_INFO.email}
                    </a>
                    , or visit our counter at <strong>{SHOP_INFO.address}</strong> with your Order ID and payment reference.
                  </p>
                </section>
              </div>
            </>
          )}

          {page === 'contact' && (
            <>
              <div className="px-6 sm:px-8 py-6 bg-gradient-to-r from-[#422C09] via-[#5A3C0B] to-[#422C09] text-[#FFF5E1] border-b border-[#C48B28]/30">
                <div className="flex items-center gap-2 text-[#EBC176] text-xs font-bold uppercase tracking-wider mb-1">
                  <Phone className="w-4 h-4" />
                  <span>{SHOP_INFO.name} Support</span>
                </div>
                <h1 className="text-2xl sm:text-3xl font-black tracking-tight">Contact Us</h1>
                <p className="text-xs sm:text-sm text-[#FFF5E1]/80 mt-1">
                  Need help with a print order, payment, or pickup? Reach our campus print counter directly.
                </p>
              </div>

              <div className="px-6 sm:px-8 py-7 space-y-6 text-sm text-[#422C09]/90 leading-relaxed">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="p-4 rounded-2xl bg-[#FFF9ED] border border-[#C48B28]/25 flex items-start gap-3">
                    <div className="w-10 h-10 rounded-xl bg-[#422C09] text-[#EBC176] flex items-center justify-center shrink-0">
                      <MapPin className="w-5 h-5" />
                    </div>
                    <div>
                      <p className="text-xs font-bold uppercase tracking-wider text-[#C48B28]">Shop Address</p>
                      <p className="font-extrabold text-[#422C09] mt-0.5">{SHOP_INFO.name}</p>
                      <p className="text-[#5A3C0B] text-xs mt-0.5">{SHOP_INFO.address}</p>
                    </div>
                  </div>

                  <div className="p-4 rounded-2xl bg-[#FFF9ED] border border-[#C48B28]/25 flex items-start gap-3">
                    <div className="w-10 h-10 rounded-xl bg-[#422C09] text-[#EBC176] flex items-center justify-center shrink-0">
                      <Clock className="w-5 h-5" />
                    </div>
                    <div>
                      <p className="text-xs font-bold uppercase tracking-wider text-[#C48B28]">Opening Hours</p>
                      <p className="font-extrabold text-[#422C09] mt-0.5">{SHOP_INFO.openingHours}</p>
                      <p className="text-[#5A3C0B] text-xs mt-0.5">Counter pickup &amp; order support</p>
                    </div>
                  </div>

                  <a
                    href={`tel:${SHOP_INFO.phone}`}
                    className="p-4 rounded-2xl bg-[#FFF9ED] border border-[#C48B28]/25 hover:border-[#C48B28] transition-colors flex items-start gap-3"
                  >
                    <div className="w-10 h-10 rounded-xl bg-[#422C09] text-[#EBC176] flex items-center justify-center shrink-0">
                      <Phone className="w-5 h-5" />
                    </div>
                    <div>
                      <p className="text-xs font-bold uppercase tracking-wider text-[#C48B28]">Phone</p>
                      <p className="font-extrabold text-[#422C09] mt-0.5">{SHOP_INFO.phone}</p>
                      <p className="text-[#5A3C0B] text-xs mt-0.5">Call for urgent order cancellations or pickup help</p>
                    </div>
                  </a>

                  <a
                    href={`mailto:${SHOP_INFO.email}`}
                    className="p-4 rounded-2xl bg-[#FFF9ED] border border-[#C48B28]/25 hover:border-[#C48B28] transition-colors flex items-start gap-3"
                  >
                    <div className="w-10 h-10 rounded-xl bg-[#422C09] text-[#EBC176] flex items-center justify-center shrink-0">
                      <Mail className="w-5 h-5" />
                    </div>
                    <div>
                      <p className="text-xs font-bold uppercase tracking-wider text-[#C48B28]">Email</p>
                      <p className="font-extrabold text-[#422C09] mt-0.5 break-all">{SHOP_INFO.email}</p>
                      <p className="text-[#5A3C0B] text-xs mt-0.5">For receipts, payment verification, or refund queries</p>
                    </div>
                  </a>
                </div>

                <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 text-xs text-[#5A3C0B] space-y-1">
                  <p className="font-bold text-[#422C09]">Faster Support Tip</p>
                  <p>
                    When contacting us about an order or payment, please keep your <strong>Order ID</strong> (e.g., PE...) and your <strong>Razorpay Payment ID / UPI UTR number</strong> handy so we can assist you immediately.
                  </p>
                </div>
              </div>
            </>
          )}
        </article>
      </main>

      {/* Simple Footer */}
      <footer className="bg-[#5A3C0B] text-[#FFF5E1]/80 py-6 border-t border-[#452D07] text-xs">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 flex flex-col sm:flex-row items-center justify-between gap-3">
          <span>
            © {new Date().getFullYear()} {SHOP_INFO.name} • {SHOP_INFO.address}
          </span>
          <div className="flex flex-wrap items-center justify-center gap-4">
            {NAV_ITEMS.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectPage(item.id)}
                className={`hover:text-[#FFF5E1] hover:underline cursor-pointer ${
                  item.id === page ? 'text-[#FFF5E1] font-bold underline' : 'text-[#FFF5E1]/75'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      </footer>
    </div>
  );
};
