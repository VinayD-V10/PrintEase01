import { useSyncExternalStore } from 'react';

/**
 * Simple language support for the student screens: English, Kannada, Hindi.
 * The choice is remembered on the phone. Missing words fall back to English.
 */
export type Lang = 'en' | 'kn' | 'hi';
export const LANGS: { id: Lang; label: string }[] = [
  { id: 'en', label: 'English' },
  { id: 'kn', label: 'ಕನ್ನಡ' },
  { id: 'hi', label: 'हिन्दी' },
];

const STORAGE_KEY = 'printease_lang';

const en = {
  'form.drop': 'Drop file here or',
  'form.browse': 'browse',
  'opt.a4': 'A4 Standard',
  'opt.a3': 'A3 Large',
  'opt.single': 'Single Sided',
  'opt.double': 'Double Sided',
  'opt.copyOne': '1 Copy',
  'opt.copyMany': '{n} Copies',
  'opt.ppsHint': 'Good for notes and slides: 2 or 4 pages on each side costs less.',
  'nav.upload': 'Upload',
  'nav.track': 'Track',
  'nav.wallet': 'Wallet',
  'nav.orders': 'Orders',
  'nav.account': 'Account',
  'hero.badge': 'Fastest Campus Xerox & Printing Station',
  'hero.tagline': '“Your Documents. Our Priority.”',
  'hero.steps': 'Upload • Pay • Print • Done!',
  'hero.cta': 'Upload Document & Print',
  'lang.label': 'Language',
  'install.button': 'Install PrintEase app on your phone',
  'install.ios': 'On iPhone: tap the Share button (square with an arrow) at the bottom of Safari, then tap "Add to Home Screen".',

  'form.title': 'Upload & Print',
  'form.step1': '1. Upload Your File',
  'form.step2': '2. Choose Print Options',
  'form.step3': '3. Contact Details',
  'form.total': 'Total Price',
  'form.reviewPay': 'Review & Pay',
  'form.preparing': 'Preparing Order...',
  'form.addFile': '+ Add another file (same print settings)',
  'form.uploading': 'Uploading…',
  'form.filesTotal': 'Total: {files} files • {pages} pages',
  'form.filesHint': 'Page numbers run through all files in order (file 1 first). All files use the same print settings.',

  'opt.color': 'Print Color',
  'opt.bw': 'Black & White',
  'opt.colorPrint': 'Color Print',
  'opt.someColor': 'Color Specific Pages',
  'opt.paper': 'Paper Size',
  'opt.side': 'Print Side',
  'opt.copies': 'Number of Copies',
  'opt.pages': 'Pages to Print',
  'opt.allPages': 'All pages',
  'opt.choosePages': 'Choose pages',
  'opt.pps': 'Pages per Sheet Side',
  'opt.normal': 'Normal',
  'opt.perSide': '{n} per side',
  'opt.binding': 'Binding',
  'opt.direction': 'Page Direction',
  'opt.lamination': 'Lamination',
  'opt.speed': 'Print Speed',
  'opt.standard': 'Standard',
  'opt.urgent': '⚡ Urgent',
  'opt.pickup': 'When will you pick it up?',
  'opt.pickupHint': 'The shop prints orders that are needed sooner first.',

  'pickup.ASAP': 'As soon as possible',
  'pickup.BEFORE_11': 'Before 11 AM',
  'pickup.BEFORE_13': 'Before 1 PM',
  'pickup.BEFORE_16': 'Before 4 PM',
  'pickup.BEFORE_19': 'Before 7 PM',
  'pickup.TOMORROW': 'Tomorrow',

  'queue.next': "You're next in line",
  'queue.ahead': '{n} orders ahead of you',
  'queue.aheadOne': '1 order ahead of you',
  'queue.readyAround': 'ready around {time}',
  'queue.ready': 'Ready for pickup! Show your pickup code at the counter.',

  'status.PENDING_PAYMENT': 'Payment pending',
  'status.PAID': 'Paid',
  'status.RECEIVED': 'Received',
  'status.PRINTING': 'Printing',
  'status.BINDING': 'Binding',
  'status.READY_FOR_PICKUP': 'Ready for pickup',
  'status.COMPLETED': 'Picked up',
  'status.CANCELLED': 'Cancelled',
  'status.FAILED': 'Failed',
};

type Key = keyof typeof en;

const kn: Partial<Record<Key, string>> = {
  'form.drop': 'ಫೈಲ್ ಅನ್ನು ಇಲ್ಲಿ ಹಾಕಿ ಅಥವಾ',
  'form.browse': 'ಆರಿಸಿ',
  'opt.a4': 'A4 ಸಾಮಾನ್ಯ',
  'opt.a3': 'A3 ದೊಡ್ಡದು',
  'opt.single': 'ಒಂದು ಬದಿ',
  'opt.double': 'ಎರಡೂ ಬದಿ',
  'opt.copyOne': '1 ಪ್ರತಿ',
  'opt.copyMany': '{n} ಪ್ರತಿಗಳು',
  'opt.ppsHint': 'ನೋಟ್ಸ್ ಮತ್ತು ಸ್ಲೈಡ್‌ಗಳಿಗೆ ಒಳ್ಳೆಯದು: ಒಂದು ಬದಿಗೆ 2 ಅಥವಾ 4 ಪುಟಗಳು ಕಡಿಮೆ ಖರ್ಚು.',
  'nav.upload': 'ಅಪ್‌ಲೋಡ್',
  'nav.track': 'ಟ್ರ್ಯಾಕ್',
  'nav.wallet': 'ವಾಲೆಟ್',
  'nav.orders': 'ಆರ್ಡರ್‌ಗಳು',
  'nav.account': 'ಖಾತೆ',
  'hero.badge': 'ಕ್ಯಾಂಪಸ್‌ನ ವೇಗದ ಜೆರಾಕ್ಸ್ ಮತ್ತು ಪ್ರಿಂಟಿಂಗ್ ಕೇಂದ್ರ',
  'hero.tagline': '“ನಿಮ್ಮ ದಾಖಲೆಗಳು. ನಮ್ಮ ಆದ್ಯತೆ.”',
  'hero.steps': 'ಅಪ್‌ಲೋಡ್ • ಪಾವತಿ • ಪ್ರಿಂಟ್ • ಮುಗಿಯಿತು!',
  'hero.cta': 'ದಾಖಲೆ ಅಪ್‌ಲೋಡ್ ಮಾಡಿ, ಪ್ರಿಂಟ್ ಮಾಡಿ',
  'lang.label': 'ಭಾಷೆ',
  'install.button': 'PrintEase ಆ್ಯಪ್ ಅನ್ನು ನಿಮ್ಮ ಫೋನ್‌ಗೆ ಇನ್‌ಸ್ಟಾಲ್ ಮಾಡಿ',
  'install.ios': 'iPhone ನಲ್ಲಿ: Safari ಕೆಳಗಿನ Share ಬಟನ್ ಒತ್ತಿ, ನಂತರ "Add to Home Screen" ಒತ್ತಿ.',

  'form.title': 'ಅಪ್‌ಲೋಡ್ ಮತ್ತು ಪ್ರಿಂಟ್',
  'form.step1': '1. ನಿಮ್ಮ ಫೈಲ್ ಅಪ್‌ಲೋಡ್ ಮಾಡಿ',
  'form.step2': '2. ಪ್ರಿಂಟ್ ಆಯ್ಕೆಗಳನ್ನು ಆರಿಸಿ',
  'form.step3': '3. ಸಂಪರ್ಕ ವಿವರಗಳು',
  'form.total': 'ಒಟ್ಟು ಬೆಲೆ',
  'form.reviewPay': 'ಪರಿಶೀಲಿಸಿ ಮತ್ತು ಪಾವತಿಸಿ',
  'form.preparing': 'ಆರ್ಡರ್ ಸಿದ್ಧವಾಗುತ್ತಿದೆ...',
  'form.addFile': '+ ಇನ್ನೊಂದು ಫೈಲ್ ಸೇರಿಸಿ (ಅದೇ ಪ್ರಿಂಟ್ ಆಯ್ಕೆಗಳು)',
  'form.uploading': 'ಅಪ್‌ಲೋಡ್ ಆಗುತ್ತಿದೆ…',
  'form.filesTotal': 'ಒಟ್ಟು: {files} ಫೈಲ್‌ಗಳು • {pages} ಪುಟಗಳು',
  'form.filesHint': 'ಪುಟ ಸಂಖ್ಯೆಗಳು ಎಲ್ಲಾ ಫೈಲ್‌ಗಳಲ್ಲಿ ಕ್ರಮವಾಗಿ ಮುಂದುವರಿಯುತ್ತವೆ (ಮೊದಲು ಫೈಲ್ 1). ಎಲ್ಲಾ ಫೈಲ್‌ಗಳಿಗೆ ಒಂದೇ ಪ್ರಿಂಟ್ ಆಯ್ಕೆಗಳು.',

  'opt.color': 'ಪ್ರಿಂಟ್ ಬಣ್ಣ',
  'opt.bw': 'ಕಪ್ಪು ಬಿಳುಪು',
  'opt.colorPrint': 'ಬಣ್ಣದ ಪ್ರಿಂಟ್',
  'opt.someColor': 'ಕೆಲವು ಪುಟಗಳು ಮಾತ್ರ ಬಣ್ಣದಲ್ಲಿ',
  'opt.paper': 'ಕಾಗದದ ಗಾತ್ರ',
  'opt.side': 'ಪ್ರಿಂಟ್ ಬದಿ',
  'opt.copies': 'ಪ್ರತಿಗಳ ಸಂಖ್ಯೆ',
  'opt.pages': 'ಪ್ರಿಂಟ್ ಮಾಡಬೇಕಾದ ಪುಟಗಳು',
  'opt.allPages': 'ಎಲ್ಲಾ ಪುಟಗಳು',
  'opt.choosePages': 'ಪುಟಗಳನ್ನು ಆರಿಸಿ',
  'opt.pps': 'ಒಂದು ಬದಿಗೆ ಎಷ್ಟು ಪುಟಗಳು',
  'opt.normal': 'ಸಾಮಾನ್ಯ',
  'opt.perSide': 'ಒಂದು ಬದಿಗೆ {n}',
  'opt.binding': 'ಬೈಂಡಿಂಗ್',
  'opt.direction': 'ಪುಟದ ದಿಕ್ಕು',
  'opt.lamination': 'ಲ್ಯಾಮಿನೇಶನ್',
  'opt.speed': 'ಪ್ರಿಂಟ್ ವೇಗ',
  'opt.standard': 'ಸಾಮಾನ್ಯ',
  'opt.urgent': '⚡ ತುರ್ತು',
  'opt.pickup': 'ನೀವು ಯಾವಾಗ ತೆಗೆದುಕೊಳ್ಳುತ್ತೀರಿ?',
  'opt.pickupHint': 'ಬೇಗ ಬೇಕಾದ ಆರ್ಡರ್‌ಗಳನ್ನು ಅಂಗಡಿ ಮೊದಲು ಪ್ರಿಂಟ್ ಮಾಡುತ್ತದೆ.',

  'pickup.ASAP': 'ಆದಷ್ಟು ಬೇಗ',
  'pickup.BEFORE_11': 'ಬೆಳಿಗ್ಗೆ 11ರ ಒಳಗೆ',
  'pickup.BEFORE_13': 'ಮಧ್ಯಾಹ್ನ 1ರ ಒಳಗೆ',
  'pickup.BEFORE_16': 'ಸಂಜೆ 4ರ ಒಳಗೆ',
  'pickup.BEFORE_19': 'ಸಂಜೆ 7ರ ಒಳಗೆ',
  'pickup.TOMORROW': 'ನಾಳೆ',

  'queue.next': 'ಮುಂದಿನ ಸರದಿ ನಿಮ್ಮದು',
  'queue.ahead': 'ನಿಮ್ಮ ಮುಂದೆ {n} ಆರ್ಡರ್‌ಗಳಿವೆ',
  'queue.aheadOne': 'ನಿಮ್ಮ ಮುಂದೆ 1 ಆರ್ಡರ್ ಇದೆ',
  'queue.readyAround': 'ಸುಮಾರು {time}ಕ್ಕೆ ಸಿದ್ಧ',
  'queue.ready': 'ತೆಗೆದುಕೊಳ್ಳಲು ಸಿದ್ಧ! ಕೌಂಟರ್‌ನಲ್ಲಿ ನಿಮ್ಮ ಪಿಕಪ್ ಕೋಡ್ ತೋರಿಸಿ.',

  'status.PENDING_PAYMENT': 'ಪಾವತಿ ಬಾಕಿ',
  'status.PAID': 'ಪಾವತಿಸಲಾಗಿದೆ',
  'status.RECEIVED': 'ಸ್ವೀಕರಿಸಲಾಗಿದೆ',
  'status.PRINTING': 'ಪ್ರಿಂಟ್ ಆಗುತ್ತಿದೆ',
  'status.BINDING': 'ಬೈಂಡಿಂಗ್ ಆಗುತ್ತಿದೆ',
  'status.READY_FOR_PICKUP': 'ತೆಗೆದುಕೊಳ್ಳಲು ಸಿದ್ಧ',
  'status.COMPLETED': 'ತೆಗೆದುಕೊಳ್ಳಲಾಗಿದೆ',
  'status.CANCELLED': 'ರದ್ದಾಗಿದೆ',
  'status.FAILED': 'ವಿಫಲವಾಗಿದೆ',
};

const hi: Partial<Record<Key, string>> = {
  'form.drop': 'फ़ाइल यहाँ छोड़ें या',
  'form.browse': 'चुनें',
  'opt.a4': 'A4 सामान्य',
  'opt.a3': 'A3 बड़ा',
  'opt.single': 'एक तरफ़',
  'opt.double': 'दोनों तरफ़',
  'opt.copyOne': '1 कॉपी',
  'opt.copyMany': '{n} कॉपियाँ',
  'opt.ppsHint': 'नोट्स और स्लाइड के लिए अच्छा: एक साइड पर 2 या 4 पेज सस्ता पड़ता है।',
  'nav.upload': 'अपलोड',
  'nav.track': 'ट्रैक',
  'nav.wallet': 'वॉलेट',
  'nav.orders': 'ऑर्डर',
  'nav.account': 'खाता',
  'hero.badge': 'कैंपस का सबसे तेज़ ज़ेरॉक्स और प्रिंटिंग स्टेशन',
  'hero.tagline': '“आपके दस्तावेज़। हमारी प्राथमिकता।”',
  'hero.steps': 'अपलोड • भुगतान • प्रिंट • हो गया!',
  'hero.cta': 'दस्तावेज़ अपलोड करें और प्रिंट करें',
  'lang.label': 'भाषा',
  'install.button': 'PrintEase ऐप अपने फ़ोन में इंस्टॉल करें',
  'install.ios': 'iPhone पर: Safari में नीचे Share बटन दबाएं, फिर "Add to Home Screen" दबाएं।',

  'form.title': 'अपलोड और प्रिंट',
  'form.step1': '1. अपनी फ़ाइल अपलोड करें',
  'form.step2': '2. प्रिंट विकल्प चुनें',
  'form.step3': '3. संपर्क विवरण',
  'form.total': 'कुल कीमत',
  'form.reviewPay': 'देखें और भुगतान करें',
  'form.preparing': 'ऑर्डर तैयार हो रहा है...',
  'form.addFile': '+ एक और फ़ाइल जोड़ें (वही प्रिंट विकल्प)',
  'form.uploading': 'अपलोड हो रहा है…',
  'form.filesTotal': 'कुल: {files} फ़ाइलें • {pages} पेज',
  'form.filesHint': 'पेज नंबर सभी फ़ाइलों में क्रम से गिने जाते हैं (पहले फ़ाइल 1)। सभी फ़ाइलों पर एक जैसे प्रिंट विकल्प लगेंगे।',

  'opt.color': 'प्रिंट रंग',
  'opt.bw': 'ब्लैक एंड व्हाइट',
  'opt.colorPrint': 'रंगीन प्रिंट',
  'opt.someColor': 'कुछ पेज रंगीन',
  'opt.paper': 'पेपर साइज़',
  'opt.side': 'प्रिंट साइड',
  'opt.copies': 'कॉपियों की संख्या',
  'opt.pages': 'प्रिंट करने वाले पेज',
  'opt.allPages': 'सभी पेज',
  'opt.choosePages': 'पेज चुनें',
  'opt.pps': 'एक साइड पर कितने पेज',
  'opt.normal': 'सामान्य',
  'opt.perSide': 'एक साइड पर {n}',
  'opt.binding': 'बाइंडिंग',
  'opt.direction': 'पेज की दिशा',
  'opt.lamination': 'लैमिनेशन',
  'opt.speed': 'प्रिंट स्पीड',
  'opt.standard': 'सामान्य',
  'opt.urgent': '⚡ अर्जेंट',
  'opt.pickup': 'आप कब लेने आएंगे?',
  'opt.pickupHint': 'जो ऑर्डर जल्दी चाहिए, दुकान उन्हें पहले प्रिंट करती है।',

  'pickup.ASAP': 'जितनी जल्दी हो सके',
  'pickup.BEFORE_11': 'सुबह 11 बजे से पहले',
  'pickup.BEFORE_13': 'दोपहर 1 बजे से पहले',
  'pickup.BEFORE_16': 'शाम 4 बजे से पहले',
  'pickup.BEFORE_19': 'शाम 7 बजे से पहले',
  'pickup.TOMORROW': 'कल',

  'queue.next': 'अगला नंबर आपका है',
  'queue.ahead': 'आपसे पहले {n} ऑर्डर हैं',
  'queue.aheadOne': 'आपसे पहले 1 ऑर्डर है',
  'queue.readyAround': 'लगभग {time} तक तैयार',
  'queue.ready': 'लेने के लिए तैयार! काउंटर पर अपना पिकअप कोड दिखाएं।',

  'status.PENDING_PAYMENT': 'भुगतान बाकी',
  'status.PAID': 'भुगतान हो गया',
  'status.RECEIVED': 'प्राप्त हुआ',
  'status.PRINTING': 'प्रिंट हो रहा है',
  'status.BINDING': 'बाइंडिंग हो रही है',
  'status.READY_FOR_PICKUP': 'लेने के लिए तैयार',
  'status.COMPLETED': 'ले लिया गया',
  'status.CANCELLED': 'रद्द',
  'status.FAILED': 'विफल',
};

const DICTS: Record<Lang, Partial<Record<Key, string>>> = { en, kn, hi };

function readLang(): Lang {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return v === 'kn' || v === 'hi' ? v : 'en';
  } catch {
    return 'en';
  }
}

let current: Lang = typeof window !== 'undefined' ? readLang() : 'en';
const listeners = new Set<() => void>();

function applyHtmlLang(lang: Lang) {
  try {
    document.documentElement.lang = lang === 'en' ? 'en' : `${lang}-IN`;
  } catch {
    // ignore
  }
}
if (typeof window !== 'undefined') applyHtmlLang(current);

export function setLanguage(lang: Lang) {
  current = lang;
  try {
    localStorage.setItem(STORAGE_KEY, lang);
  } catch {
    // ignore
  }
  applyHtmlLang(lang);
  listeners.forEach((l) => l());
}

export function translate(lang: Lang, key: string, vars?: Record<string, string | number>): string {
  let text = (DICTS[lang] as Record<string, string>)[key] ?? (en as Record<string, string>)[key] ?? key;
  if (vars) for (const [k, v] of Object.entries(vars)) text = text.split(`{${k}}`).join(String(v));
  return text;
}

/** const { t, lang } = useT();  t('form.step1') */
export function useT() {
  const lang = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
    () => 'en' as Lang
  );
  return { lang, t: (key: string, vars?: Record<string, string | number>) => translate(lang, key, vars) };
}
