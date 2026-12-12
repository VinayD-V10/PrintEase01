import JSZip from 'jszip';
import CFB from 'cfb';

/**
 * How a page count was worked out:
 * - 'exact'     → read from the document itself (PDF pages, or the page total Word saved in the .docx)
 * - 'estimated' → worked out from the text (Word files without a saved total, old .doc, .txt)
 * - 'image'     → a photo, always printed on one page
 */
export type PageCountSource = 'exact' | 'estimated' | 'image';

export interface PageCountResult {
  pageCount: number;
  pageCountSource: PageCountSource;
}

const MAX_PAGES = 2000;
// Words that fit on an A4 page shrink with the square of the font size.
// Calibrated against real rendered documents: ≈ 52000 / (font size in pt)²
// (11 pt ≈ 430 words/page, 12 pt ≈ 360, 14 pt ≈ 265).
const WORDS_PER_PAGE_CONSTANT = 52000;
const DEFAULT_FONT_PT = 11;

function wordsPerPage(fontPt: number): number {
  const pt = Number.isFinite(fontPt) && fontPt >= 6 && fontPt <= 40 ? fontPt : DEFAULT_FONT_PT;
  return WORDS_PER_PAGE_CONSTANT / (pt * pt);
}

/** Body font size from word/styles.xml: the "Normal" style, else the document default. */
function readBodyFontPt(stylesXml: string | undefined): number {
  if (!stylesXml) return DEFAULT_FONT_PT;
  const normal = stylesXml.match(/<w:style\b[^>]*w:styleId="Normal"[^>]*>([\s\S]*?)<\/w:style>/);
  const normalSize = normal?.[1].match(/<w:sz\s+w:val="(\d+)"/);
  if (normalSize) return parseInt(normalSize[1], 10) / 2;
  const defaults = stylesXml.match(/<w:rPrDefault>([\s\S]*?)<\/w:rPrDefault>/);
  const defaultSize = defaults?.[1].match(/<w:sz\s+w:val="(\d+)"/);
  if (defaultSize) return parseInt(defaultSize[1], 10) / 2;
  return DEFAULT_FONT_PT;
}

function clampPages(n: number): number {
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(MAX_PAGES, Math.round(n));
}

function countWords(text: string): number {
  const words = text.trim().split(/\s+/).filter(Boolean);
  return words.length;
}

/**
 * Decide between the page total saved inside the file and an estimate from its content.
 * Some tools (Google Docs exports, converters, scripts) leave a stale "1" in the saved
 * total, so the saved number is only trusted when the content roughly agrees with it.
 */
function reconcilePages(savedPages: number, contentEstimate: number): PageCountResult {
  if (savedPages > 0 && savedPages >= contentEstimate * 0.75) {
    return { pageCount: clampPages(savedPages), pageCountSource: 'exact' };
  }
  return { pageCount: clampPages(contentEstimate), pageCountSource: 'estimated' };
}

/**
 * .docx files are zip archives.
 * - docProps/app.xml holds <Pages>N</Pages>, which Microsoft Word updates on save.
 * - word/document.xml holds the text, page breaks, images and (when saved by Word)
 *   <w:lastRenderedPageBreak/> markers at each page boundary Word last laid out.
 */
export async function countDocxPages(buffer: Buffer): Promise<PageCountResult> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    throw new Error('This Word file could not be read. Please save it again or upload it as PDF.');
  }

  const documentXml = await zip.file('word/document.xml')?.async('string');
  if (!documentXml) {
    throw new Error('This Word file could not be read. Please save it again or upload it as PDF.');
  }

  let savedPages = 0;
  const appXml = await zip.file('docProps/app.xml')?.async('string');
  if (appXml) {
    const match = appXml.match(/<(?:\w+:)?Pages>\s*(\d+)\s*<\/(?:\w+:)?Pages>/);
    savedPages = match ? parseInt(match[1], 10) : 0;
  }

  const hardBreaks = (documentXml.match(/<w:br\b[^>]*w:type="page"[^>]*\/?>/g) || []).length;
  const sectionBreaks = (documentXml.match(/<w:type\s+w:val="(?:nextPage|oddPage|evenPage)"\s*\/>/g) || []).length;
  const renderedBreaks = (documentXml.match(/<w:lastRenderedPageBreak\s*\/>/g) || []).length;

  const stylesXml = await zip.file('word/styles.xml')?.async('string');
  const wpp = wordsPerPage(readBodyFontPt(stylesXml));

  const textParts = documentXml.match(/<w:t\b[^>]*>([^<]*)<\/w:t>/g) || [];
  const words = countWords(textParts.map((t) => t.replace(/<[^>]+>/g, '')).join(' '));
  const images = (documentXml.match(/<w:drawing\b|<w:pict\b/g) || []).length;
  const tables = (documentXml.match(/<w:tbl>/g) || []).length;

  // Word's own layout markers are the best evidence when present.
  if (renderedBreaks > 0) {
    const laidOutPages = renderedBreaks + 1;
    if (savedPages > 0 && Math.abs(savedPages - laidOutPages) <= 1) {
      return { pageCount: clampPages(savedPages), pageCountSource: 'exact' };
    }
    return reconcilePages(savedPages, Math.max(laidOutPages, hardBreaks + sectionBreaks + 1));
  }

  const contentEstimate = Math.max(
    hardBreaks + sectionBreaks + 1,
    Math.round(words / wpp) + Math.ceil(images / 2) + Math.floor(tables / 3),
    1
  );
  return reconcilePages(savedPages, contentEstimate);
}

/**
 * Old binary .doc files keep the page total Word last saved in the
 * "\u0005SummaryInformation" stream (property 14 = PIDSI_PAGECOUNT).
 */
function readDocSummaryPageCount(buffer: Buffer): number {
  try {
    const container = CFB.read(buffer, { type: 'buffer' });
    const entry = CFB.find(container, '\u0005SummaryInformation');
    if (!entry || !entry.content) return 0;
    const data = Buffer.from(entry.content as unknown as Uint8Array);
    if (data.length < 48) return 0;
    const sectionOffset = data.readUInt32LE(44);
    if (sectionOffset + 8 > data.length) return 0;
    const propCount = data.readUInt32LE(sectionOffset + 4);
    for (let i = 0; i < propCount && i < 64; i++) {
      const pairAt = sectionOffset + 8 + i * 8;
      if (pairAt + 8 > data.length) break;
      const propId = data.readUInt32LE(pairAt);
      const valueAt = sectionOffset + data.readUInt32LE(pairAt + 4);
      if (propId === 14 && valueAt + 8 <= data.length) {
        const vt = data.readUInt16LE(valueAt);
        if (vt === 3) return data.readInt32LE(valueAt + 4); // VT_I4
        if (vt === 2) return data.readInt16LE(valueAt + 4); // VT_I2
      }
    }
  } catch {
    // Not a readable OLE file — fall through to the estimate
  }
  return 0;
}

function countDocWords(buffer: Buffer): number {
  let body = buffer;
  try {
    const container = CFB.read(buffer, { type: 'buffer' });
    const stream = CFB.find(container, 'WordDocument');
    if (stream?.content) body = Buffer.from(stream.content as unknown as Uint8Array);
  } catch {
    // keep whole buffer
  }
  // Text may be stored as 8-bit or UTF-16; count real word-like tokens in both and keep the larger.
  const tokenRe = /\p{L}{2,}/gu;
  const latinWords = (body.toString('latin1').match(tokenRe) || []).length;
  const utf16Words = (body.toString('utf16le').match(tokenRe) || []).length;
  return Math.max(latinWords, utf16Words);
}

/**
 * Old binary .doc files: use Word's saved page total when the content agrees with it,
 * otherwise estimate from the text.
 */
export function countDocPages(buffer: Buffer): PageCountResult {
  const saved = readDocSummaryPageCount(buffer);
  const estimate = Math.max(1, Math.round(countDocWords(buffer) / wordsPerPage(DEFAULT_FONT_PT)));
  return reconcilePages(saved, estimate);
}

export function countTextPages(buffer: Buffer): PageCountResult {
  const lines = buffer.toString('utf8').split(/\r?\n/).length;
  return { pageCount: clampPages(Math.ceil(lines / 45)), pageCountSource: 'estimated' };
}
