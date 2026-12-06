import type { ExtraBlock } from '../types';
import { WEEKDAYS_SHORT, formatShortRange, formatTime, weekdayOf } from './time';

/** Weekdays a block repeats on, sorted. A weekly block with no days uses its start day. */
export function extraDays(block: ExtraBlock): number[] {
  const days = block.weekdays?.length ? block.weekdays : [weekdayOf(block.date)];
  return [...new Set(days)].sort((a, b) => a - b);
}

/** True when the block offers availability on a calendar date. */
export function extraOccursOn(block: ExtraBlock, date: string): boolean {
  if (block.repeat !== 'weekly' || !block.until) return block.date === date;
  if (date < block.date || date > block.until) return false;
  return extraDays(block).includes(weekdayOf(date));
}

/** Human summary of when a block applies and the hours offered. */
export function extraSummary(block: ExtraBlock): string {
  const hours = `${formatTime(block.start)}–${formatTime(block.end)}`;
  if (block.repeat !== 'weekly' || !block.until) {
    return `${formatShortRange(block.date, block.date)} · ${hours}`;
  }
  const days = extraDays(block)
    .map((day) => WEEKDAYS_SHORT[day])
    .join(', ');
  return `${days} · ${formatShortRange(block.date, block.until)} · ${hours}`;
}
