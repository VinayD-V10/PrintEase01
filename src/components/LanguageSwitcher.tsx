import React from 'react';
import { Languages } from 'lucide-react';
import { LANGS, setLanguage, useT, type Lang } from '../i18n';

/** English / ಕನ್ನಡ / हिन्दी switch for students */
export const LanguageSwitcher: React.FC<{ className?: string }> = ({ className = '' }) => {
  const { lang, t } = useT();
  return (
    <label className={`inline-flex items-center gap-1.5 text-xs font-bold ${className}`}>
      <Languages className="w-4 h-4 text-[#C48B28]" aria-hidden="true" />
      <span className="sr-only">{t('lang.label')}</span>
      <select
        value={lang}
        onChange={(e) => setLanguage(e.target.value as Lang)}
        className="bg-black/30 border border-[#C48B28]/50 rounded-lg px-2 py-1.5 text-[#FFF5E1] text-xs font-bold cursor-pointer"
        aria-label={t('lang.label')}
      >
        {LANGS.map((l) => (
          <option key={l.id} value={l.id} className="text-slate-900">
            {l.label}
          </option>
        ))}
      </select>
    </label>
  );
};
