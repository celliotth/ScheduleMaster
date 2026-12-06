import { toMin, toTime } from './time';

export type TrimSide = 'start' | 'end';

export interface LaborShift {
  templateId: string;
  start: string;
  end: string;
}

export interface LaborPreview extends LaborShift {
  cut: number;
}

/**
 * Splits the hours to cut evenly across the chosen shifts and trims each one from
 * the chosen side. Every shift keeps at least one hour, so an oversized cut is
 * clamped rather than collapsing a shift.
 */
export function distributeLaborCut(
  shifts: LaborShift[],
  totalMinutes: number,
  sides: Record<string, TrimSide>,
): LaborPreview[] {
  const chosen = shifts.filter((shift) => sides[shift.templateId]);
  if (!chosen.length || totalMinutes <= 0) return [];

  const share = Math.floor(totalMinutes / chosen.length);
  let remainder = totalMinutes - share * chosen.length;
  const out: LaborPreview[] = [];

  for (const shift of chosen) {
    let cut = share;
    if (remainder > 0) {
      cut += 1;
      remainder -= 1;
    }
    const rawLength = toMin(shift.end) - toMin(shift.start);
    const length = rawLength > 0 ? rawLength : rawLength + 24 * 60;
    cut = Math.min(cut, Math.max(0, length - 60));
    if (cut <= 0) continue;
    const side = sides[shift.templateId];
    out.push({
      templateId: shift.templateId,
      start: toTime(toMin(shift.start) + (side === 'start' ? cut : 0)),
      end: toTime(toMin(shift.end) - (side === 'end' ? cut : 0)),
      cut,
    });
  }

  return out;
}
