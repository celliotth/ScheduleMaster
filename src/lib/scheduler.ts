import type {
  AppState,
  Assignment,
  AssignmentTag,
  Employee,
  Plan,
  RoleId,
  SchedulingRules,
  WeekOverrides,
} from '../types';
import { certificationName, certificationsFor, isFullTime, roleName, templateLocationIds } from '../types';
import { addDays, parseDate, startOfWeek, toMin, toTime, weekdayOf } from './time';
import { checkRest, normaliseRules } from './rules';
import { extraOccursOn } from './extra';
import { ratingFor, ratingLabel, shiftSlot } from './shifts';

/** Anything shorter than this is handled manually. */
export const MIN_SEGMENT = 120;
const DAILY_SOFT = 8 * 60;
const DAILY_HARD = 12 * 60;
const WEEKLY_OVERTIME = 12 * 60;

export const uid = (prefix = 'id') =>
  `${prefix}-${Math.random().toString(36).slice(2, 8)}${Date.now().toString(36).slice(-3)}`;

interface WorkItem {
  id: string;
  date: string;
  employeeId: string;
  locationId: string;
  role: RoleId;
  templateId: string;
  start: number;
  end: number;
  source: Assignment['source'];
  tags: AssignmentTag[];
  note?: string;
}

interface Need {
  id: string;
  date: string;
  locationId: string;
  templateId: string;
  label: string;
  role: RoleId;
  start: number;
  end: number;
  headcount: number;
  requires: string[];
}

interface Window {
  start: number;
  end: number;
  extra: boolean;
}

interface Interval {
  start: number;
  end: number;
}

interface Ctx {
  state: AppState;
  needs: Need[];
  pool: WorkItem[];
  /** Shifts in the weeks either side, read-only, for rest checks at the boundary. */
  around: WorkItem[];
  rules: SchedulingRules;
  /** Assignments from the previous week, used as a soft preference for continuity. */
  previousWeekAssignments: Assignment[];
}

export function isOnVacation(state: AppState, employeeId: string, date: string): boolean {
  return state.requests.some(
    (r) => r.status === 'approved' && r.employeeId === employeeId && date >= r.start && date <= r.end,
  );
}

function mergeWindows(windows: Window[]): Window[] {
  const sorted = [...windows].sort((a, b) => a.start - b.start);
  const out: Window[] = [];
  for (const w of sorted) {
    const last = out[out.length - 1];
    if (last && w.start <= last.end) {
      last.end = Math.max(last.end, w.end);
      last.extra = last.extra && w.extra;
    } else {
      out.push({ ...w });
    }
  }
  return out;
}

/** All the time an employee could work on a date: normal availability + declared extra time. */
function rawAvailabilityWindows(state: AppState, emp: Employee, date: string): Window[] {
  if (isOnVacation(state, emp.id, date)) return [];
  if (emp.terminationDate && date > emp.terminationDate) return [];
  const wd = weekdayOf(date);
  const list: Window[] = [];
  const a = emp.availability[wd];
  if (a?.available) {
    // Managers only mark the days they can step in, so an "on" day means any time.
    const s = emp.kind === 'manager' ? 0 : toMin(a.start);
    let e = emp.kind === 'manager' ? 24 * 60 : toMin(a.end);
    // Treat 23:59 as midnight so an all-day person covers the turn of the day.
    if (e === 24 * 60 - 1) e = 24 * 60;
    // An end before the start means the window runs past midnight (e.g. 10pm–7am).
    if (e <= s) e += 24 * 60;
    if (e > s) list.push({ start: s, end: e, extra: false });
  }
  for (const x of emp.extra) {
    if (!extraOccursOn(x, date)) continue;
    const s = toMin(x.start);
    let e = toMin(x.end);
    if (e === 24 * 60 - 1) e = 24 * 60;
    if (e <= s) e += 24 * 60;
    if (e > s) list.push({ start: s, end: e, extra: true });
  }
  return mergeWindows(list);
}

/** Availability that also stretches across midnight when the person is available
 *  late on this day and early on the next, so overnight shifts (11pm–7am) can
 *  be auto-filled for all-day staff instead of stopping at midnight. */
export function availabilityWindows(state: AppState, emp: Employee, date: string): Window[] {
  const base = rawAvailabilityWindows(state, emp, date);
  const next = rawAvailabilityWindows(state, emp, addDays(date, 1));
  const out = [...base];
  for (const w of base) {
    // A window that runs late into the day (22:00 or later) can carry an
    // overnight shift into the next morning.
    if (w.end < 22 * 60) continue;
    const earlyNext = next.filter((nw) => nw.start === 0);
    if (earlyNext.length) {
      for (const nw of earlyNext) {
        out.push({ start: w.start, end: nw.end + 24 * 60, extra: w.extra && nw.extra });
      }
    } else {
      // No early availability tomorrow: still allow a normal overnight shift
      // (up to 8 h) that starts on this day.
      out.push({ start: w.start, end: w.end + 8 * 60, extra: w.extra });
    }
  }
  return mergeWindows(out);
}

export function buildNeeds(
  state: AppState,
  weekStart: string,
  overrides?: WeekOverrides,
  roles?: RoleId[],
): Need[] {
  const dates = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const needs: Need[] = [];
  for (const t of state.templates) {
    if (roles && !roles.includes(t.role)) continue;
    for (const locationId of templateLocationIds(t)) {
      for (const date of dates) {
        if (!t.weekdays.includes(weekdayOf(date))) continue;
        // Labor saver can shorten a shift for one specific day only.
        const override = overrides?.[date]?.[t.id];
        const start = override ? toMin(override.start) : toMin(t.start);
        let end = override ? toMin(override.end) : toMin(t.end);
        // A finish before the start is an overnight shift: 11pm–7am runs 8 hours.
        if (end <= start) end += 24 * 60;
        needs.push({
          id: `${t.id}-${locationId}-${date}`,
          date,
          locationId,
          templateId: t.id,
          label: t.label,
          role: t.role,
          start,
          end,
          headcount: Math.max(1, t.headcount),
          requires: t.requires || [],
        });
      }
    }
  }
  return needs.sort((a, b) => (a.date === b.date ? a.start - b.start : a.date < b.date ? -1 : 1));
}

function itemFromAssignment(a: Assignment): WorkItem {
  return {
    id: a.id,
    date: a.date,
    employeeId: a.employeeId,
    locationId: a.locationId,
    role: a.role,
    templateId: a.templateId,
    start: toMin(a.start),
    // Keep overnight shifts continuous in every calculation (11pm–7am = 8 h).
    end: toMin(a.end) > toMin(a.start) ? toMin(a.end) : toMin(a.end) + 24 * 60,
    source: a.source,
    tags: [...a.tags],
    note: a.note,
  };
}

function assignmentFromItem(i: WorkItem, needs: Need[]): Assignment {
  const need = needs.find(
    (n) => n.templateId === i.templateId && n.date === i.date && n.locationId === i.locationId,
  );
  const tags = new Set<AssignmentTag>(i.tags.filter((t) => t !== 'split'));
  if (need && (i.start > need.start || i.end < need.end)) tags.add('split');
  return {
    id: i.id,
    date: i.date,
    employeeId: i.employeeId,
    locationId: i.locationId,
    role: i.role,
    templateId: i.templateId,
    start: toTime(i.start),
    end: toTime(i.end),
    source: i.source,
    tags: [...tags],
    note: i.note,
  };
}

function roleItems(pool: WorkItem[], need: Need): WorkItem[] {
  return pool.filter(
    (i) => i.date === need.date && i.role === need.role && i.locationId === need.locationId,
  );
}

function mergeIntervals(list: Interval[]): Interval[] {
  const sorted = [...list].sort((a, b) => a.start - b.start);
  const out: Interval[] = [];
  for (const i of sorted) {
    const last = out[out.length - 1];
    if (last && i.start <= last.end) last.end = Math.max(last.end, i.end);
    else out.push({ ...i });
  }
  return out;
}

function uncoveredIntervals(need: Need, items: WorkItem[]): Interval[] {
  const relevant = items.filter((i) => i.end > need.start && i.start < need.end);
  const points = new Set<number>([need.start, need.end]);
  for (const i of relevant) {
    points.add(Math.max(need.start, i.start));
    points.add(Math.min(need.end, i.end));
  }
  const sorted = [...points].sort((a, b) => a - b);
  const gaps: Interval[] = [];
  for (let k = 0; k < sorted.length - 1; k += 1) {
    const a = sorted[k];
    const b = sorted[k + 1];
    if (b <= a) continue;
    const count = relevant.filter((i) => i.start <= a && i.end >= b).length;
    if (count < need.headcount) gaps.push({ start: a, end: b });
  }
  return mergeIntervals(gaps);
}

function freeSegments(span: Interval, occupied: Interval[]): Interval[] {
  let segments: Interval[] = [span];
  for (const o of occupied) {
    if (o.end <= span.start || o.start >= span.end) continue;
    const next: Interval[] = [];
    for (const s of segments) {
      if (o.end <= s.start || o.start >= s.end) {
        next.push(s);
        continue;
      }
      if (o.start > s.start) next.push({ start: s.start, end: Math.min(o.start, s.end) });
      if (o.end < s.end) next.push({ start: Math.max(o.end, s.start), end: s.end });
    }
    segments = next;
  }
  return segments.filter((s) => s.end > s.start);
}

function weeklyMinutes(pool: WorkItem[], employeeId: string): number {
  return pool
    .filter((i) => i.employeeId === employeeId)
    .reduce((sum, i) => sum + (i.end - i.start), 0);
}

function dailyMinutes(pool: WorkItem[], employeeId: string, date: string): number {
  return pool
    .filter((i) => i.employeeId === employeeId && i.date === date)
    .reduce((sum, i) => sum + (i.end - i.start), 0);
}

function daysWorked(pool: WorkItem[], employeeId: string): number {
  return new Set(pool.filter((i) => i.employeeId === employeeId).map((i) => i.date)).size;
}

function consecutiveDaysWith(pool: WorkItem[], employeeId: string, date: string): number {
  const days = new Set(pool.filter((i) => i.employeeId === employeeId).map((i) => i.date));
  days.add(date);
  let count = 1;
  for (let day = addDays(date, -1); days.has(day); day = addDays(day, -1)) count += 1;
  for (let day = addDays(date, 1); days.has(day); day = addDays(day, 1)) count += 1;
  return count;
}

function absoluteMinutes(date: string, minutes: number): number {
  const parsed = parseDate(date);
  return (
    Math.round(Date.UTC(parsed.getFullYear(), parsed.getMonth(), parsed.getDate()) / 60000) +
    minutes
  );
}

/** Catches cross-midnight overlap, where a Sunday 11pm–7am shift meets a Monday shift. */
function clashesWithPool(pool: WorkItem[], date: string, start: number, end: number): boolean {
  const startAbs = absoluteMinutes(date, start);
  const endAbs = startAbs + (end - start);
  return pool.some((item) => {
    const itemStart = absoluteMinutes(item.date, item.start);
    const itemEnd = itemStart + (item.end - item.start);
    return itemStart < endAbs && itemEnd > startAbs;
  });
}

function scoreFor(
  ctx: Ctx,
  emp: Employee,
  seg: Interval,
  gap: Interval,
  weeklyUsed: number,
  date: string,
  locationId: string,
  templateId: string,
): number {
  const len = seg.end - seg.start;
  const full = seg.start === gap.start && seg.end === gap.end ? 150 : 0;
  const target = Math.max(emp.targetHours, 1) * 60;
  const underTarget = Math.max(0, 1 - (weeklyUsed + len) / target);
  const weeklyHoursPenalty = (weeklyUsed / 60) * 4;
  const alreadyToday = ctx.pool.some((i) => i.employeeId === emp.id && i.date === date) ? 35 : 0;
  const sameLocation = ctx.pool.some(
    (i) => i.employeeId === emp.id && i.date === date && i.locationId === locationId,
  )
    ? 15
    : 0;
  const crossLocation = Math.max(0, emp.locationIds.length - 1) * 8;
  // Home hotel: someone based at this hotel should cover it before a visitor.
  const homeBonus = emp.homeLocationId === locationId ? 350 : 0;
  // Preferred shift: honour an explicit standard-shift preference, and a
  // morning/day/evening/night preference that matches this shift's slot.
  const preferredTemplateBonus =
    emp.preferredTemplateId && emp.preferredTemplateId === templateId ? 450 : 0;
  // Continuity: prefer the person who covered this same shift last week.
  const continuityBonus = ctx.previousWeekAssignments.some(
    (a) => a.employeeId === emp.id && a.templateId === templateId && a.locationId === locationId,
  )
    ? 100
    : 0;
  const preferredSlotBonus =
    emp.shiftPreference && emp.shiftPreference !== 'any' && shiftSlot(seg.start) === emp.shiftPreference
      ? 120
      : 0;
  // Skill rating for this part of the day: strong shifts pull someone in,
  // weak ones push them away. It is a nudge, never a hard limit.
  const preferred = ratingFor(emp, seg.start) >= 4 ? 25 : 0;
  const rating = (ratingFor(emp, seg.start) - 3) * 65;
  // Full-time staff are the backbone of the rota: schedule them first and
  // fill part-time staff in around them.
  const fullTimeBonus = isFullTime(emp) ? 300 : 0;
  // A long drive matters most on a short shift: a 2 h shift should not go to
  // someone travelling an hour when a closer colleague can do it.
  const drive = Math.max(0, emp.driveMinutes || 0);
  const driveWeight = len <= 4 * 60 ? 3 : len <= 6 * 60 ? 1 : 0.25;
  return (
    len * 1.5 +
    full +
    underTarget * 300 +
    alreadyToday +
    sameLocation +
    preferred +
    rating +
    fullTimeBonus +
    homeBonus +
    preferredTemplateBonus +
    preferredSlotBonus +
    continuityBonus -
    crossLocation -
    drive * driveWeight     - daysWorked(ctx.pool, emp.id) * 30 -
    weeklyHoursPenalty
  );
}

function chooseCandidate(
  ctx: Ctx,
  need: Need,
  gap: Interval,
  phase: 1 | 2 | 3,
  onlyEmployeeId?: string,
): WorkItem | null {
  const rules = ctx.rules;
  const dailyCap = Math.min(
    phase === 1 ? DAILY_SOFT : DAILY_HARD,
    rules.dailyMax.enabled ? rules.dailyMax.hours * 60 : Number.POSITIVE_INFINITY,
  );
  const maxShift = rules.shiftLength.enabled
    ? rules.shiftLength.maxHours * 60
    : Number.POSITIVE_INFINITY;
  const maxSplitGap = rules.splitShift.maxGapHours * 60;
  const options: { score: number; item: WorkItem; full: boolean }[] = [];

  for (const emp of ctx.state.employees) {
    if (onlyEmployeeId && emp.id !== onlyEmployeeId) continue;
    const isManager = emp.kind === 'manager';
    // Managers cover only after the normal team and overtime have had their go.
    if (phase === 3 ? !isManager : isManager) continue;
    if (!emp.roles.includes(need.role)) continue;
    if (!emp.locationIds.includes(need.locationId)) continue;
    if (isManager) {
      const requiredLevel =
        need.role === 'breakfast' || need.role === 'front-desk'
          ? 'front-of-house'
          : need.role === 'maintenance' || need.role === 'laundry'
            ? 'back-of-house'
            : 'all';
      const level = emp.managerLevel || 'all';
      if (level !== 'all' && level !== requiredLevel) continue;
    }
    // A required certificate (food handling, bar service…) is a hard filter.
    if (need.requires.some((cert) => !(emp.certifications || []).includes(cert))) continue;
    if (isOnVacation(ctx.state, emp.id, need.date)) continue;
    if (emp.terminationDate && need.date > emp.terminationDate) continue;

    const existing = ctx.pool.filter((i) => i.employeeId === emp.id && i.date === need.date);
    // Split shifts off means one shift per person per day.
    if (existing.length > 0 && !rules.splitShift.enabled) continue;
    if (
      rules.maxConsecutiveDays.enabled &&
      // Count the neighbouring weeks too: a run that started last week still counts.
      consecutiveDaysWith([...ctx.pool, ...ctx.around], emp.id, need.date) >
        rules.maxConsecutiveDays.days
    ) {
      continue;
    }

    const dailyUsed = existing.reduce((sum, i) => sum + (i.end - i.start), 0);
    const dailyRoom = dailyCap - dailyUsed;
    if (dailyRoom < MIN_SEGMENT) continue;

    const weeklyUsed = weeklyMinutes(ctx.pool, emp.id);
    const weeklyCap = emp.maxHours * 60;
    const weeklyRoom = weeklyCap - weeklyUsed;
    if (weeklyRoom < MIN_SEGMENT) continue;

    const limit = Math.min(dailyRoom, weeklyRoom, maxShift);
    const otherDays = [...ctx.pool, ...ctx.around].filter(
      (i) => i.employeeId === emp.id && i.date !== need.date,
    );

    for (const win of availabilityWindows(ctx.state, emp, need.date)) {
      const start = Math.max(gap.start, win.start);
      const end0 = Math.min(gap.end, win.end);
      if (end0 - start < MIN_SEGMENT) continue;
      const end = Math.min(end0, start + limit);
      if (end - start < MIN_SEGMENT) continue;

      const free = freeSegments({ start, end }, existing);
      for (const f of free) {
        if (f.end - f.start < MIN_SEGMENT) continue;
        if (existing.length > 0) {
          const splitGap = Math.min(
            ...existing.map((i) => (f.start >= i.end ? f.start - i.end : i.start - f.end)),
          );
          if (splitGap > maxSplitGap) continue;
        }
        if (
          clashesWithPool(
            [...ctx.pool, ...ctx.around].filter((i) => i.employeeId === emp.id),
            need.date,
            f.start,
            f.end,
          )
        ) {
          continue;
        }
        const rest = checkRest(rules, need.date, f.start, f.end, otherDays);
        if (rest.blocked) continue;
        const score =
          scoreFor(ctx, emp, f, gap, weeklyUsed, need.date, need.locationId, need.templateId) -
          rest.shortfallMinutes * 0.4;
        const full = f.start === gap.start && f.end === gap.end;
        const tags: AssignmentTag[] = [];
        if (win.extra) tags.push('extra');
        if (isManager) tags.push('manager');
        else if (phase === 2) tags.push('overtime');
        options.push({
          score: score + (full ? 1000 : 0),
          item: {
            id: uid('asg'),
            date: need.date,
            employeeId: emp.id,
            locationId: need.locationId,
            role: need.role,
            templateId: need.templateId,
            start: f.start,
            end: f.end,
            source: 'auto',
            tags,
          },
          full,
        });
      }
    }
  }

  // Prefer a single person covering the whole gap over stitching several people together.
  const fullOptions = options.filter((o) => o.full);
  const pool2 = fullOptions.length ? fullOptions : options;
  if (!pool2.length) return null;
  pool2.sort((a, b) => b.score - a.score);
  return pool2[0].item;
}

function fill(ctx: Ctx, phase: 1 | 2 | 3): boolean {
  let progress = true;
  let any = false;
  while (progress) {
    progress = false;
    for (const need of ctx.needs) {
      let guard = 0;
      while (guard < 40) {
        guard += 1;
        const gaps = uncoveredIntervals(need, roleItems(ctx.pool, need));
        if (!gaps.length) break;
        let picked = false;
        for (const gap of gaps) {
          const pick = chooseCandidate(ctx, need, gap, phase);
          if (pick) {
            ctx.pool.push(pick);
            picked = true;
            progress = true;
            any = true;
            break;
          }
        }
        if (!picked) break;
      }
    }
  }
  return any;
}

function uncoveredMinutes(ctx: Ctx, need: Need): number {
  return uncoveredIntervals(need, roleItems(ctx.pool, need)).reduce(
    (sum, gap) => sum + (gap.end - gap.start),
    0,
  );
}

function needForItem(ctx: Ctx, item: WorkItem): Need | undefined {
  return ctx.needs.find(
    (n) => n.templateId === item.templateId && n.date === item.date && n.locationId === item.locationId,
  );
}

/** Fill whatever is open on one need with regular staff only. Returns the shifts added. */
function refillWithStaff(ctx: Ctx, need: Need): WorkItem[] {
  const added: WorkItem[] = [];
  for (let guard = 0; guard < 10; guard += 1) {
    const gaps = uncoveredIntervals(need, roleItems(ctx.pool, need));
    if (!gaps.length) break;
    let picked: WorkItem | null = null;
    for (const gap of gaps) {
      picked = chooseCandidate(ctx, need, gap, 2);
      if (picked) break;
    }
    if (!picked) break;
    ctx.pool.push(picked);
    added.push(picked);
  }
  return added;
}

/**
 * Before a manager is called in, try a swap: a team member who could cover the
 * open shift but has run out of hours (or is busy that day) hands one of their
 * other auto-filled shifts to a colleague who still has room, and takes the open
 * shift instead. Only swaps that leave fewer open hours overall are kept.
 */
function relieve(ctx: Ctx): boolean {
  let any = false;
  for (let round = 0; round < 6; round += 1) {
    let progress = false;
    for (const need of ctx.needs) {
      const gaps = uncoveredIntervals(need, roleItems(ctx.pool, need));
      for (const gap of gaps) {
        if (gap.end - gap.start < MIN_SEGMENT) continue;
        if (trySwapInto(ctx, need, gap)) {
          progress = true;
          any = true;
          break;
        }
      }
    }
    if (!progress) break;
  }
  return any;
}

function trySwapInto(ctx: Ctx, need: Need, gap: Interval): boolean {
  for (const emp of ctx.state.employees) {
    if (emp.kind === 'manager') continue;
    if (!emp.roles.includes(need.role) || !emp.locationIds.includes(need.locationId)) continue;
    if (need.requires.some((cert) => !(emp.certifications || []).includes(cert))) continue;
    const covers = availabilityWindows(ctx.state, emp, need.date).some(
      (w) => Math.min(w.end, gap.end) - Math.max(w.start, gap.start) >= MIN_SEGMENT,
    );
    if (!covers) continue;
    const theirs = ctx.pool.filter(
      (i) =>
        i.employeeId === emp.id &&
        i.source === 'auto' &&
        !i.tags.includes('locked') &&
        !(i.date === need.date && i.templateId === need.templateId && i.locationId === need.locationId),
    );
    for (const moved of theirs) {
      const otherNeed = needForItem(ctx, moved);
      if (!otherNeed) continue;
      const before = uncoveredMinutes(ctx, need) + uncoveredMinutes(ctx, otherNeed);
      const at = ctx.pool.indexOf(moved);
      ctx.pool.splice(at, 1);
      const take = chooseCandidate(ctx, need, gap, 2, emp.id);
      if (!take) {
        ctx.pool.splice(at, 0, moved);
        continue;
      }
      ctx.pool.push(take);
      const refill = refillWithStaff(ctx, otherNeed);
      const after = uncoveredMinutes(ctx, need) + uncoveredMinutes(ctx, otherNeed);
      if (after < before) return true;
      // Undo: the swap did not leave fewer open hours.
      for (const item of [take, ...refill]) ctx.pool.splice(ctx.pool.indexOf(item), 1);
      ctx.pool.splice(at, 0, moved);
    }
  }
  return false;
}

/** If a gap sits directly beside an existing shift, offer to lengthen that shift (flagged for approval). */
function extend(ctx: Ctx): boolean {
  let progress = true;
  let any = false;
  let guard = 0;
  while (progress && guard < 60) {
    guard += 1;
    progress = false;
    for (const need of ctx.needs) {
      const gaps = uncoveredIntervals(need, roleItems(ctx.pool, need));
      for (const gap of gaps) {
        let best: { score: number; item: WorkItem; start: number; end: number } | null = null;
        for (const item of ctx.pool) {
          if (item.source !== 'auto') continue;
          if (item.tags.includes('locked')) continue;
          if (item.date !== need.date || item.role !== need.role) continue;
          const emp = ctx.state.employees.find((e) => e.id === item.employeeId);
          if (!emp) continue;
          const dailyUsed = dailyMinutes(ctx.pool, emp.id, need.date);
          const weeklyUsed = weeklyMinutes(ctx.pool, emp.id);
          const dayCap = ctx.rules.dailyMax.enabled
            ? ctx.rules.dailyMax.hours * 60
            : DAILY_HARD;
          const shiftCap = ctx.rules.shiftLength.enabled
            ? ctx.rules.shiftLength.maxHours * 60 - (item.end - item.start)
            : Number.POSITIVE_INFINITY;
          const room = Math.min(
            dayCap - dailyUsed,
            emp.maxHours * 60 + WEEKLY_OVERTIME - weeklyUsed,
            shiftCap,
          );
          if (room < 60) continue;

          const extendRight = item.end === gap.start;
          const extendLeft = item.start === gap.end;
          if (!extendRight && !extendLeft) continue;

          const gapSize = extendRight ? gap.end - item.end : item.start - gap.start;
          const added = Math.min(gapSize, room);
          if (added < 60) continue;

          const start = extendRight ? item.start : item.start - added;
          const end = extendRight ? item.end + added : item.end;
          const others = ctx.pool.filter(
            (o) => o.id !== item.id && o.employeeId === emp.id && o.date === need.date,
          );
          if (others.some((o) => o.start < end && o.end > start)) continue;
          const rest = checkRest(
            ctx.rules,
            need.date,
            start,
            end,
            [...ctx.pool, ...ctx.around].filter(
              (o) => o.id !== item.id && o.employeeId === emp.id && o.date !== need.date,
            ),
          );
          if (rest.blocked) continue;

          const score = added * 2;
          if (!best || score > best.score) best = { score, item, start, end };
        }
        if (best) {
          const emp = ctx.state.employees.find((e) => e.id === best!.item.employeeId);
          const weeklyAfter = weeklyMinutes(ctx.pool, best.item.employeeId);
          const added = best.end - best.start - (best.item.end - best.item.start);
          best.item.start = best.start;
          best.item.end = best.end;
          if (!best.item.tags.includes('extended')) best.item.tags.push('extended');
          if (emp && weeklyAfter + added > emp.maxHours * 60 && !best.item.tags.includes('overtime')) {
            best.item.tags.push('overtime');
          }
          best.item.note = 'Shift extended to cover a gap — needs approval';
          progress = true;
          any = true;
        }
      }
    }
  }
  return any;
}

export function generateSchedule(
  state: AppState,
  weekStart: string,
  previous?: Plan,
  options?: { keepAll?: boolean; allowExtend?: boolean; roles?: RoleId[]; previousWeekPlan?: Plan },
): Assignment[] {
  const keepAll = options?.keepAll ?? false;
  const allowExtend = options?.allowExtend ?? true;
  const roles = options?.roles;
  const needs = buildNeeds(state, weekStart, previous?.overrides, roles);
  const pool: WorkItem[] = [];

  // Seed a brand-new week from the previous week's schedule: copy each assignment
  // one week forward, then drop anyone on approved leave or past their term date
  // (and anyone whose availability no longer covers that shift). The filler
  // below then tops up whatever is left open.
  const previousWeekPlan = options?.previousWeekPlan;
  if (!previous && previousWeekPlan) {
    // Ordinary shifts first: a training shift shadows one of them, and that is
    // easier to read in the pool once the shift it sits on is already carried.
    const carried = [...previousWeekPlan.assignments].sort(
      (a, b) =>
        Number((a.tags || []).includes('training')) - Number((b.tags || []).includes('training')),
    );
    for (const a of carried) {
      const training = (a.tags || []).includes('training');
      const emp = state.employees.find((e) => e.id === a.employeeId);
      if (!emp) continue;
      const newDate = addDays(a.date, 7);
      if (isOnVacation(state, a.employeeId, newDate)) continue;
      if (emp.terminationDate && newDate > emp.terminationDate) continue;
      const need = needs.find(
        (n) => n.templateId === a.templateId && n.date === newDate && n.locationId === a.locationId,
      );
      if (!need) continue;
      // Managers are never carried forward: last week's cover was a stopgap, so
      // the team gets first go at that shift again this week.
      if (emp.kind === 'manager') continue;
      // The person must still be trained, based and certified for this shift.
      if (!emp.roles.includes(need.role) || !emp.locationIds.includes(need.locationId)) continue;
      if (need.requires.some((cert) => !(emp.certifications || []).includes(cert))) continue;
      // Availability check: the person must still cover this shift.
      const s = toMin(a.start);
      let e = toMin(a.end);
      if (e <= s) e += 24 * 60;
      const wins = availabilityWindows(state, emp, newDate);
      if (!wins.some((w) => w.start <= s && w.end >= e)) continue;
      // Never carry someone past their weekly maximum.
      if (weeklyMinutes(pool, emp.id) + (e - s) > emp.maxHours * 60) continue;
      // The copy is a fresh draft: Regenerate may rebalance it, and last week's
      // overtime / extension / trade flags do not apply to this week. Training is
      // the exception: it stays a training shift rather than becoming normal cover.
      const shifted: Assignment = {
        ...a,
        id: uid('asg'),
        date: newDate,
        source: 'auto',
        tags: training ? ['training'] : [],
        note: training ? a.note : undefined,
      };
      pool.push(itemFromAssignment(shifted));
    }
  }

  // Keep hand-made and already published shifts, but drop people who are now on leave.
  // With keepAll, existing auto shifts are kept too, so only blanks get filled.
  if (previous) {
    for (const a of previous.assignments) {
      if (!keepAll && a.source === 'auto' && (!roles || roles.includes(a.role))) continue;
      const emp = state.employees.find((e) => e.id === a.employeeId);
      if (!emp) continue;
      if (isOnVacation(state, a.employeeId, a.date)) continue;
      const empTerm = state.employees.find((e) => e.id === a.employeeId)?.terminationDate;
      if (empTerm && a.date > empTerm) continue;
      pool.push(itemFromAssignment(a));
    }
  }

  // Rest rules look at the neighbouring weeks too, so a Sunday-night finish is
  // held against a Monday-morning start.
  const around: WorkItem[] = [];
  for (const offset of [-1, 1]) {
    const plan = state.plans[addDays(weekStart, offset * 7)];
    if (!plan) continue;
    for (const a of plan.assignments) around.push(itemFromAssignment(a));
  }

  const ctx: Ctx = {
    state,
    needs,
    pool,
    around,
    rules: normaliseRules(state.rules),
    previousWeekAssignments: options?.previousWeekPlan?.assignments ?? [],
  };
  fill(ctx, 1);
  fill(ctx, 2);
  // Swap shifts around the team before anyone senior is pulled in.
  if (relieve(ctx)) fill(ctx, 2);
  // Shifts are no longer extended to cover gaps; leave them for manual assignment.
  // Managers are the last resort: only gaps that survived staff and overtime.
  fill(ctx, 3);
  return pool.map((i) => assignmentFromItem(i, needs));
}

export interface UncoveredGap {
  id: string;
  date: string;
  locationId: string;
  templateId: string;
  label: string;
  role: RoleId;
  start: string;
  end: string;
  startMin: number;
  endMin: number;
  reason: string;
}

function diagnose(state: AppState, need: Need, gap: Interval): string {
  const trained = state.employees.filter((e) => e.roles.includes(need.role));
  if (!trained.length) return `No one is trained for ${roleName(need.role)}.`;
  const where = state.locations.find((l) => l.id === need.locationId)?.name ?? 'this hotel';
  const atLocation = trained.filter((e) => e.locationIds.includes(need.locationId));
  if (!atLocation.length) {
    return `No ${roleName(need.role)} staff are assigned to ${where}.`;
  }
  const active = atLocation.filter(
    (e) => !isOnVacation(state, e.id, need.date) && !(e.terminationDate && need.date > e.terminationDate),
  );
  if (!active.length) {
    return `Everyone at ${where} who can do ${roleName(need.role)} is on leave.`;
  }
  if (need.requires.length) {
    const holders = active.filter((e) =>
      need.requires.every((cert) => (e.certifications || []).includes(cert)),
    );
    const holderCovers = holders.some((e) =>
      availabilityWindows(state, e, need.date).some(
        (window) => window.start < gap.end && window.end > gap.start,
      ),
    );
    if (!holderCovers) {
      return `Needs ${need.requires.map((cert) => certificationName(cert, certificationsFor(state)).toLowerCase()).join(' + ')} — no one who holds it is free for this time.`;
    }
  }
  const windows = active.flatMap((e) => availabilityWindows(state, e, need.date));
  if (!windows.some((w) => w.start < gap.end && w.end > gap.start)) {
    return 'No available team member covers this time.';
  }
  if (gap.end - gap.start < MIN_SEGMENT) return 'Only a short gap remains — assign it manually.';
  return 'No one can take this without extra hours — assign manually or widen availability.';
}

export function computeUncovered(
  state: AppState,
  weekStart: string,
  assignments: Assignment[],
  overrides?: WeekOverrides,
): UncoveredGap[] {
  const needs = buildNeeds(state, weekStart, overrides);
  const items = assignments.map(itemFromAssignment);
  const out: UncoveredGap[] = [];
  for (const need of needs) {
    const gaps = uncoveredIntervals(need, roleItems(items, need));
    for (const gap of gaps) {
      out.push({
        id: `${need.id}-${gap.start}`,
        date: need.date,
        locationId: need.locationId,
        templateId: need.templateId,
        label: need.label,
        role: need.role,
        start: toTime(gap.start),
        end: toTime(gap.end),
        startMin: gap.start,
        endMin: gap.end,
        reason: diagnose(state, need, gap),
      });
    }
  }
  return out;
}

export interface CandidateOption {
  employeeId: string;
  name: string;
  start: string;
  end: string;
  extra: boolean;
  kind: 'staff' | 'manager';
  driveMinutes: number;
  rating: number;
  ratingLabel: string;
  score?: number;
  restWarning?: boolean;
  busyToday?: boolean;
}

/** Team members the manager can drop into a specific open gap. */
export function assignableEmployees(state: AppState, gap: UncoveredGap): CandidateOption[] {
  const options: CandidateOption[] = [];
  const template = state.templates.find((item) => item.id === gap.templateId);
  const requires = template?.requires || [];
  // Best-effort view of the current week so hours can inform the ranking.
  // Use the hotel's own week start (Sunday or Monday) so the right week's hours count.
  const weekStart = startOfWeek(gap.date, state.locations[0]?.weekStartsOn === 1 ? 1 : 0);
  const plan = state.plans[weekStart];
  const weeklyFor = (empId: string) =>
    (plan?.assignments || [])
      .filter((a) => a.employeeId === empId)
      .reduce((sum, a) => {
        const length = toMin(a.end) - toMin(a.start);
        return sum + (length > 0 ? length : length + 24 * 60);
      }, 0);
  const dailyFor = (empId: string, date: string) =>
    (plan?.assignments || [])
      .filter((a) => a.employeeId === empId && a.date === date)
      .reduce((sum, a) => {
        const length = toMin(a.end) - toMin(a.start);
        return sum + (length > 0 ? length : length + 24 * 60);
      }, 0);

  for (const emp of state.employees) {
    if (!emp.roles.includes(gap.role)) continue;
    if (!emp.locationIds.includes(gap.locationId)) continue;
    if (emp.terminationDate && gap.date > emp.terminationDate) continue;
    if (emp.kind === 'manager') {
      const requiredLevel =
        gap.role === 'breakfast' || gap.role === 'front-desk'
          ? 'front-of-house'
          : gap.role === 'maintenance' || gap.role === 'laundry'
            ? 'back-of-house'
            : 'all';
      const level = emp.managerLevel || 'all';
      if (level !== 'all' && level !== requiredLevel) continue;
    }
    if (requires.some((cert) => !(emp.certifications || []).includes(cert))) continue;
    if (isOnVacation(state, emp.id, gap.date)) continue;
    const weeklyUsed = weeklyFor(emp.id);
    const dailyUsed = dailyFor(emp.id, gap.date);
    const rules = normaliseRules(state.rules);
    const otherShifts = Object.values(state.plans).flatMap((p) =>
      (p.assignments || []).filter((a) => a.employeeId === emp.id),
    );
    for (const w of availabilityWindows(state, emp, gap.date)) {
      const start = Math.max(w.start, gap.startMin);
      const end = Math.min(w.end, gap.endMin);
      if (end - start >= 30) {
        const len = end - start;
        const target = Math.max(emp.targetHours, 1) * 60;
        const underTarget = Math.max(0, 1 - (weeklyUsed + len) / target);
    const weeklyHoursPenalty = (weeklyUsed / 60) * 4;
    const alreadyToday = dailyUsed > 0 ? 35 : 0;
        const homeBonus = emp.homeLocationId === gap.locationId ? 350 : 0;
        const preferredTemplateBonus =
          emp.preferredTemplateId && emp.preferredTemplateId === gap.templateId ? 450 : 0;
        const preferredSlotBonus =
          emp.shiftPreference && emp.shiftPreference !== 'any' && shiftSlot(start) === emp.shiftPreference
            ? 120
            : 0;
        const rating = ratingFor(emp, start);
        const preferred = rating >= 4 ? 25 : 0;
        const ratingScore = (rating - 3) * 65;
        const fullTimeBonus = isFullTime(emp) ? 300 : 0;
        const crossLocation = Math.max(0, emp.locationIds.length - 1) * 8;
        const drive = emp.driveMinutes || 0;
        const driveWeight = len <= 4 * 60 ? 3 : len <= 6 * 60 ? 1 : 0.25;
        // Managers are last-resort cover, so push them down the list.
        // Rest warning: a previous shift too close to this one.
        let restWarning = false;
        for (const other of otherShifts) {
          if (other.date === gap.date) continue;
          const otherStart = toMin(other.start);
          const otherEnd = toMin(other.end);
          const otherEndAdj = otherEnd > otherStart ? otherEnd : otherEnd + 24 * 60;
          const days = Math.round(
            (parseDate(gap.date).getTime() - parseDate(other.date).getTime()) / 86400000,
          );
          // Only consider immediately neighbouring days.
          if (Math.abs(days) > 1) continue;
          const otherStartAbs = parseDate(other.date).getTime() + otherStart * 60000;
          const otherEndAbs = parseDate(other.date).getTime() + otherEndAdj * 60000;
          const proposedStartAbs = parseDate(gap.date).getTime() + start * 60000;
          const proposedEndAbs = parseDate(gap.date).getTime() + end * 60000;
          let gapMinutes = 0;
          let hasGap = false;
          if (otherEndAbs <= proposedStartAbs) {
            gapMinutes = (proposedStartAbs - otherEndAbs) / 60000;
            hasGap = true;
          } else if (otherStartAbs >= proposedEndAbs) {
            gapMinutes = (otherStartAbs - proposedEndAbs) / 60000;
            hasGap = true;
          }
          if (hasGap && rules.minRest.enabled && gapMinutes < rules.minRest.hours * 60) {
            restWarning = true;
          }
          if (
            rules.noBackToBack &&
            days === 1 &&
            otherEndAdj >= 22 * 60 &&
            start <= 7 * 60
          ) {
            restWarning = true;
          }
        }
        const managerPenalty = emp.kind === 'manager' ? 1000 : 0;
        const score =
          len * 1.5 +
          underTarget * 300 +
          Math.max(0, (emp.maxHours * 60 - weeklyUsed - len) / 60) * 15 +
          alreadyToday +
          preferred +
          ratingScore +
          fullTimeBonus +
          homeBonus +
          preferredTemplateBonus +
          preferredSlotBonus -
          crossLocation -
          drive * driveWeight -
          managerPenalty;
        options.push({
          employeeId: emp.id,
          name: emp.name,
          start: toTime(start),
          end: toTime(end),
          extra: w.extra,
          kind: emp.kind === 'manager' ? 'manager' : 'staff',
          driveMinutes: drive,
          rating,
          ratingLabel: ratingLabel(rating),
          score,
          restWarning,
          busyToday: dailyUsed > 0,
        });
      }
    }
  }
  // Clean candidates (no same-day shift, no rest warning) first, then best score.
  return options.sort((a, b) => {
    const aEmp = state.employees.find((e) => e.id === a.employeeId);
    const bEmp = state.employees.find((e) => e.id === b.employeeId);
    const aManager = a.kind === 'manager';
    const bManager = b.kind === 'manager';
    if (aManager !== bManager) return aManager ? 1 : -1;
    const aIssue = (a.busyToday || a.restWarning) ? 1 : 0;
    const bIssue = (b.busyToday || b.restWarning) ? 1 : 0;
    if (aIssue !== bIssue) return aIssue - bIssue;
    if (a.score !== b.score) return (b.score || 0) - (a.score || 0);
    const aFull = aEmp ? isFullTime(aEmp) : true;
    const bFull = bEmp ? isFullTime(bEmp) : true;
    if (aFull !== bFull) return aFull ? -1 : 1;
    if (a.rating !== b.rating) return b.rating - a.rating;
    return a.name.localeCompare(b.name);
  });
}

export interface EmployeeHours {
  employeeId: string;
  name: string;
  roles: RoleId[];
  locationIds: string[];
  scheduledMin: number;
  targetMin: number;
  maxMin: number;
  days: number;
  flagged: number;
}

export function hoursSummary(
  state: AppState,
  _weekStart: string,
  assignments: Assignment[],
): EmployeeHours[] {
  const items = assignments.map(itemFromAssignment);
  return state.employees
    .map((emp) => {
      const mine = items.filter((i) => i.employeeId === emp.id);
      return {
        employeeId: emp.id,
        name: emp.name,
        roles: emp.roles,
        locationIds: emp.locationIds,
        scheduledMin: mine.reduce((sum, i) => sum + (i.end - i.start), 0),
        targetMin: emp.targetHours * 60,
        maxMin: emp.maxHours * 60,
        days: new Set(mine.map((i) => i.date)).size,
        flagged: mine.filter((i) => i.tags.includes('overtime') || i.tags.includes('extended')).length,
      };
    })
    .sort((a, b) => {
      const order = ['breakfast', 'front-desk', 'maintenance', 'laundry'];
      const ra = order.indexOf(a.roles[0] || '');
      const rb = order.indexOf(b.roles[0] || '');
      if (ra !== rb) return (ra === -1 ? 99 : ra) - (rb === -1 ? 99 : rb);
      return a.name.localeCompare(b.name);
    });
}
