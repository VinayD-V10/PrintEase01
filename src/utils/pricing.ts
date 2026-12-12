import type { PricingSettings, PrintOptions, PriceBreakdown } from '../types/printease';
import { parsePageRange } from './pageRange';

/**
 * ONE price calculator shared by the website (estimates, price calculator page)
 * and the server (the price that is actually charged). The server never trusts
 * counts sent by the browser: it always recalculates from the options here.
 */

export const DEFAULT_PRICING_SETTINGS: PricingSettings = {
  a4_bw: 1.0,
  a4_color: 5.0,
  a3_bw: 3.0,
  a3_color: 10.0,
  spiral_binding: 30.0,
  stapling: 5.0,
  lamination: 10.0,
  urgent_fee: 20.0,
  delivery_fee: 40.0,
};

export const ALLOWED_PAGES_PER_SHEET = [1, 2, 4] as const;
export type PagesPerSheet = (typeof ALLOWED_PAGES_PER_SHEET)[number];

export function normalizePagesPerSheet(value: unknown): PagesPerSheet {
  const n = Number(value);
  return n === 2 || n === 4 ? n : 1;
}

/**
 * Which pages of the document will be printed.
 * Empty / missing range = all pages. Returns [] when a range was given but selects nothing.
 */
export function resolveSelectedPages(documentPages: number, pageRange?: string): number[] {
  const total = Math.max(1, Math.floor(documentPages || 1));
  const range = (pageRange || '').trim();
  if (!range) return Array.from({ length: total }, (_, i) => i + 1);
  return parsePageRange(range, total);
}

/** Check a page range before ordering. Returns an error message, or null if it is fine. */
export function validatePageRange(documentPages: number, pageRange?: string): string | null {
  const range = (pageRange || '').trim();
  if (!range) return null;
  if (range.length > 300) return 'Page selection is too long.';
  if (!/^[\d\s,\-]+$/.test(range)) return 'Use only page numbers, commas and dashes, e.g. 1-5, 8, 10-12.';
  const selected = resolveSelectedPages(documentPages, range);
  if (selected.length === 0) {
    return `No valid pages selected. This document has ${documentPages} page${documentPages === 1 ? '' : 's'}.`;
  }
  return null;
}

export function calculateOrderPrice(
  documentPages: number,
  options: PrintOptions,
  pricing: PricingSettings = DEFAULT_PRICING_SETTINGS
): PriceBreakdown {
  const totalPages = Math.max(1, Math.floor(documentPages || 1));
  const copies = Math.max(1, Math.floor(options.copies || 1));
  const isDuplex = options.side_type === 'DOUBLE';
  const pagesPerSheet = normalizePagesPerSheet(options.pages_per_sheet);

  // 1. Pages chosen by the customer (all pages by default)
  let selected = resolveSelectedPages(totalPages, options.page_range);
  if (selected.length === 0) selected = Array.from({ length: totalPages }, (_, i) => i + 1);

  // 2. Which selected pages are in colour
  const isA3 = options.paper_size === 'A3';
  const bwRate = isA3 ? pricing.a3_bw : pricing.a4_bw;
  const colorRate = isA3 ? pricing.a3_color : pricing.a4_color;

  let colorPageSet = new Set<number>();
  if (options.color_type === 'COLOR') {
    colorPageSet = new Set(selected);
  } else if (options.color_type === 'MIXED') {
    const chosen = new Set(parsePageRange(options.custom_color_pages || '', totalPages));
    colorPageSet = new Set(selected.filter((p) => chosen.has(p)));
  }

  // 3. Group pages onto printed sides (2 or 4 pages per side when chosen).
  //    A side is charged as colour if any page on it is colour.
  let colorSides = 0;
  let bwSides = 0;
  for (let i = 0; i < selected.length; i += pagesPerSheet) {
    const group = selected.slice(i, i + pagesPerSheet);
    if (group.some((p) => colorPageSet.has(p))) colorSides += 1;
    else bwSides += 1;
  }
  const printedSides = colorSides + bwSides;

  const perCopyPrint = colorSides * colorRate + bwSides * bwRate;
  const printingCost = perCopyPrint * copies;
  const baseRate =
    options.color_type === 'COLOR' ? colorRate : options.color_type === 'MIXED' && printedSides > 0
      ? Math.round((perCopyPrint / printedSides) * 100) / 100
      : bwRate;

  // Paper sheets used
  const sheetsPerCopy = isDuplex ? Math.ceil(printedSides / 2) : printedSides;
  const totalSheets = sheetsPerCopy * copies;

  // Finishing & services
  const bindingCost = options.binding_type === 'SPIRAL' ? pricing.spiral_binding * copies : 0;
  const staplingCost = options.binding_type === 'STAPLE' ? pricing.stapling * copies : 0;
  const laminationCost = options.lamination ? pricing.lamination * copies : 0;
  const urgencyCost = options.urgency === 'URGENT' ? pricing.urgent_fee : 0;
  const deliveryCost = options.collection_type === 'DELIVERY' ? pricing.delivery_fee : 0;

  const subtotal = printingCost + bindingCost + staplingCost + laminationCost + urgencyCost + deliveryCost;
  const discount = subtotal >= 300 ? Math.round(subtotal * 0.05) : 0;
  const finalTotal = Math.max(1, Math.round((subtotal - discount) * 100) / 100);

  return {
    page_count: selected.length,
    document_pages: totalPages,
    selected_pages: selected.length,
    pages_per_sheet: pagesPerSheet,
    printed_sides: printedSides,
    copies,
    sheets_per_copy: sheetsPerCopy,
    total_sheets: totalSheets,
    rate_per_page: baseRate,
    printing_cost: Math.round(printingCost * 100) / 100,
    color_pages_count: colorSides,
    bw_pages_count: bwSides,
    color_rate: colorRate,
    bw_rate: bwRate,
    binding_cost: bindingCost,
    lamination_cost: laminationCost,
    stapling_cost: staplingCost,
    urgency_cost: urgencyCost,
    delivery_cost: deliveryCost,
    discount,
    final_total: finalTotal,
    locked_at: new Date().toISOString(),
  };
}

const PAPER_SIZES = ['A4', 'A3'];
const COLOR_TYPES = ['BW', 'COLOR', 'MIXED'];
const SIDE_TYPES = ['SINGLE', 'DOUBLE'];
const ORIENTATIONS = ['PORTRAIT', 'LANDSCAPE'];
const BINDING_TYPES = ['NONE', 'SPIRAL', 'STAPLE'];
const URGENCY_TYPES = ['NORMAL', 'URGENT'];
const COLLECTION_TYPES = ['PICKUP', 'DELIVERY'];
const RETENTION_CHOICES = ['SEVEN_DAYS', 'PERMANENT', 'IMMEDIATE_AFTER_PICKUP'];
export const PICKUP_SLOTS = ['ASAP', 'BEFORE_11', 'BEFORE_13', 'BEFORE_16', 'BEFORE_19', 'TOMORROW'] as const;

function pick<T extends string>(value: unknown, allowed: string[], fallback: T): T {
  const v = String(value ?? '').toUpperCase();
  return (allowed.includes(v) ? v : fallback) as T;
}

function cleanText(value: unknown, max: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  const text = String(value).replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return text ? text.slice(0, max) : undefined;
}

/**
 * Server-side: turn whatever the browser sent into safe, known print options.
 * Unknown values fall back to defaults; client-sent page counts are ignored.
 */
export function sanitizePrintOptions(raw: unknown): PrintOptions {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const copies = Math.floor(Number(o.copies));
  return {
    paper_size: pick(o.paper_size, PAPER_SIZES, 'A4'),
    color_type: pick(o.color_type, COLOR_TYPES, 'BW'),
    side_type: pick(o.side_type, SIDE_TYPES, 'SINGLE'),
    copies: Number.isFinite(copies) && copies >= 1 ? Math.min(copies, 500) : 1,
    orientation: pick(o.orientation, ORIENTATIONS, 'PORTRAIT'),
    binding_type: pick(o.binding_type, BINDING_TYPES, 'NONE'),
    lamination: o.lamination === true,
    urgency: pick(o.urgency, URGENCY_TYPES, 'NORMAL'),
    collection_type: pick(o.collection_type, COLLECTION_TYPES, 'PICKUP'),
    delivery_address: cleanText(o.delivery_address, 300),
    special_instructions: cleanText(o.special_instructions, 500),
    retention_choice: o.retention_choice ? pick(o.retention_choice, RETENTION_CHOICES, 'SEVEN_DAYS') : undefined,
    custom_color_pages: cleanText(o.custom_color_pages, 300),
    page_range: cleanText(o.page_range, 300),
    pages_per_sheet: normalizePagesPerSheet(o.pages_per_sheet),
    pickup_slot: pick(o.pickup_slot, [...PICKUP_SLOTS], 'ASAP'),
  };
}
