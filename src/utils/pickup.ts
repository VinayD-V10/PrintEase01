import type { PickupSlot } from '../types/printease';

/** Pickup time choices shown to students, in the order they happen. */
export const PICKUP_SLOT_OPTIONS: { id: PickupSlot; label: string; short: string; untilHour: number | null }[] = [
  { id: 'ASAP', label: 'As soon as possible', short: 'ASAP', untilHour: null },
  { id: 'BEFORE_11', label: 'Before 11 AM', short: 'Before 11 AM', untilHour: 11 },
  { id: 'BEFORE_13', label: 'Before 1 PM', short: 'Before 1 PM', untilHour: 13 },
  { id: 'BEFORE_16', label: 'Before 4 PM', short: 'Before 4 PM', untilHour: 16 },
  { id: 'BEFORE_19', label: 'Before 7 PM', short: 'Before 7 PM', untilHour: 19 },
  { id: 'TOMORROW', label: 'Tomorrow', short: 'Tomorrow', untilHour: null },
];

/** Current hour in India (the shop's time zone), whatever the device's time zone is. */
export function currentIndiaHour(now: Date = new Date()): number {
  const hour = new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', timeZone: 'Asia/Kolkata' }).format(now);
  return Number(hour);
}

/** A "Before X" slot can't be picked once that time has passed today. */
export function isPickupSlotAvailable(slot: PickupSlot, now: Date = new Date()): boolean {
  const def = PICKUP_SLOT_OPTIONS.find((s) => s.id === slot);
  if (!def || def.untilHour === null) return true;
  return currentIndiaHour(now) < def.untilHour;
}

export function pickupSlotLabel(slot?: string | null): string {
  return PICKUP_SLOT_OPTIONS.find((s) => s.id === slot)?.label || 'As soon as possible';
}

/**
 * Sort key for the owner's queue: orders that are needed sooner come first.
 * Uses the day the order was placed, so "Before 1 PM" from yesterday sorts before today's orders.
 */
export function pickupDeadlineMs(slot: string | undefined | null, createdAt: string): number {
  const created = new Date(createdAt);
  const createdMs = created.getTime();
  if (!slot || slot === 'ASAP') return createdMs;
  // Midnight (India time) of the day the order was placed
  const indiaDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(created); // YYYY-MM-DD
  const dayStartMs = new Date(`${indiaDay}T00:00:00+05:30`).getTime();
  if (slot === 'TOMORROW') return dayStartMs + 24 * 3600_000 + 12 * 3600_000; // tomorrow noon
  const def = PICKUP_SLOT_OPTIONS.find((s) => s.id === slot);
  return def?.untilHour ? dayStartMs + def.untilHour * 3600_000 : createdMs;
}
