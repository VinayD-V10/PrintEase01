/**
 * Server-authoritative pricing. The calculator itself lives in src/utils/pricing.ts so the
 * website's estimate and the charged price are always computed by the same code — but the
 * server always recalculates from sanitized options and never trusts prices or counts from the browser.
 */
export {
  DEFAULT_PRICING_SETTINGS,
  calculateOrderPrice,
  sanitizePrintOptions,
  validatePageRange,
  resolveSelectedPages,
} from '../src/utils/pricing';
