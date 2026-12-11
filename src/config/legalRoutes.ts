export type LegalPageId = 'privacy' | 'terms' | 'refund' | 'contact';

export const LEGAL_PAGE_PATHS: Record<LegalPageId, string> = {
  privacy: '/privacy',
  terms: '/terms',
  refund: '/refund-policy',
  contact: '/contact',
};

export function getLegalPageFromPath(pathname: string): LegalPageId | null {
  const clean = pathname.replace(/\/+$/, '').toLowerCase();
  if (clean === '/privacy' || clean === '/privacy-policy') return 'privacy';
  if (clean === '/terms' || clean === '/terms-and-conditions') return 'terms';
  if (clean === '/refund' || clean === '/refund-policy' || clean === '/cancellation-policy') return 'refund';
  if (clean === '/contact' || clean === '/contact-us') return 'contact';
  return null;
}
