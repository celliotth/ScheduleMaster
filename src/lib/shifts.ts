import type { Employee, ShiftPreference, ShiftRating, ShiftRatings, ShiftSlotName } from '../types';

export type ShiftSlot = ShiftSlotName;

export const SHIFT_PREFERENCES: { id: ShiftPreference; label: string; hint: string }[] = [
  { id: 'any', label: 'No preference', hint: 'Any shift that needs cover.' },
  { id: 'morning', label: 'Mornings', hint: 'Starts before 10am.' },
  { id: 'day', label: 'Days', hint: 'Starts 10am–3pm.' },
  { id: 'evening', label: 'Evenings', hint: 'Starts 3pm–9pm.' },
  { id: 'night', label: 'Nights', hint: 'Starts 9pm or later.' },
];

export const SHIFT_SLOTS: { id: ShiftSlot; label: string; short: string }[] = [
  { id: 'morning', label: 'Mornings', short: 'AM' },
  { id: 'day', label: 'Days', short: 'Day' },
  { id: 'evening', label: 'Evenings', short: 'PM' },
  { id: 'night', label: 'Nights', short: 'Night' },
];

export const SHIFT_RATINGS: { value: ShiftRating; label: string; short: string }[] = [
  { value: 5, label: 'Strong', short: 'Strong' },
  { value: 4, label: 'Good', short: 'Good' },
  { value: 3, label: 'Fine', short: 'Fine' },
  { value: 2, label: 'Weak', short: 'Weak' },
  { value: 1, label: 'Avoid', short: 'Avoid' },
];

/** Which part of the day a shift starts in. */
export function shiftSlot(startMinutes: number): ShiftSlot {
  const minutes = ((startMinutes % 1440) + 1440) % 1440;
  if (minutes >= 21 * 60 || minutes < 5 * 60) return 'night';
  if (minutes < 10 * 60) return 'morning';
  if (minutes < 15 * 60) return 'day';
  return 'evening';
}

export function preferenceLabel(preference?: ShiftPreference): string {
  return SHIFT_PREFERENCES.find((item) => item.id === (preference ?? 'any'))?.label ?? 'No preference';
}

export function shiftPreferenceMatches(
  preference: ShiftPreference | undefined,
  startMinutes: number,
): boolean {
  return Boolean(preference && preference !== 'any' && shiftSlot(startMinutes) === preference);
}

export function ratingLabel(rating: number): string {
  return SHIFT_RATINGS.find((item) => item.value === rating)?.label ?? 'Fine';
}

/**
 * Ratings saved before the rating scale existed fall back to the old single
 * preferred shift: that slot is a strength, everything else is simply fine.
 */
export function effectiveRatings(employee: Employee): Record<ShiftSlot, ShiftRating> {
  const saved = employee.shiftRatings || {};
  const out = {} as Record<ShiftSlot, ShiftRating>;
  for (const slot of SHIFT_SLOTS) {
    const value = saved[slot.id];
    if (value && value >= 1 && value <= 5) out[slot.id] = value as ShiftRating;
    else if (employee.shiftPreference === slot.id) out[slot.id] = 5;
    else out[slot.id] = 3;
  }
  return out;
}

export function ratingFor(employee: Employee, startMinutes: number): ShiftRating {
  return effectiveRatings(employee)[shiftSlot(startMinutes)];
}

/** Auto-fill bonus: strong shifts pull someone in, weak ones push them away. */
export function ratingBonus(employee: Employee, startMinutes: number): number {
  return (ratingFor(employee, startMinutes) - 3) * 65;
}

/** The slot someone is strongest in, or null when every slot is only "fine". */
export function bestShiftSlot(employee: Employee): ShiftSlot | null {
  const ratings = effectiveRatings(employee);
  let best: ShiftSlot | null = null;
  let bestValue = 3;
  for (const slot of SHIFT_SLOTS) {
    if (ratings[slot.id] > bestValue) {
      best = slot.id;
      bestValue = ratings[slot.id];
    }
  }
  return best;
}

export function normaliseRatings(input?: ShiftRatings | null): ShiftRatings | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const out: ShiftRatings = {};
  let any = false;
  for (const slot of SHIFT_SLOTS) {
    const raw = Number(input[slot.id]);
    if (!Number.isFinite(raw) || raw < 1 || raw > 5) continue;
    out[slot.id] = Math.round(raw) as ShiftRating;
    any = true;
  }
  return any ? out : undefined;
}
