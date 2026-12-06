import type { AppState, Assignment, SchedulingRules } from '../types';
import { CERTIFICATIONS, templateLocationIds } from '../types';
import { addDays, formatTime, hoursLabel, parseDate, toMin, toTime, weekDates } from './time';
import { normaliseRatings } from './shifts';

/** Sensible hotel defaults. Every rule can be switched off in the Rules tab. */
export const DEFAULT_RULES: SchedulingRules = {
  noBackToBack: true,
  noOverlap: true,
  maxConsecutiveDays: { enabled: true, days: 7 },
  minRest: { enabled: true, hours: 16, strength: 'prefer' },
  splitShift: { enabled: false, maxGapHours: 4 },
  shiftLength: { enabled: true, minHours: 2, maxHours: 12 },
  dailyMax: { enabled: true, hours: 12 },
};

/** A shift finishing at or after this time counts as a late shift. */
const LATE_FINISH = 22 * 60;
/** A shift starting at or before this time counts as an early shift. */
const EARLY_START = 7 * 60;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function roundHalf(value: number): number {
  return Math.round(value * 2) / 2;
}

export function normaliseRules(input?: Partial<SchedulingRules> | null): SchedulingRules {
  const source = input || {};
  return {
    noBackToBack: source.noBackToBack ?? DEFAULT_RULES.noBackToBack,
    noOverlap: source.noOverlap ?? DEFAULT_RULES.noOverlap,
    maxConsecutiveDays: {
      enabled: source.maxConsecutiveDays?.enabled ?? DEFAULT_RULES.maxConsecutiveDays.enabled,
      days: Math.round(
        clamp(
          Number(source.maxConsecutiveDays?.days ?? DEFAULT_RULES.maxConsecutiveDays.days),
          1,
          14,
        ),
      ),
    },
    minRest: {
      enabled: source.minRest?.enabled ?? DEFAULT_RULES.minRest.enabled,
      hours: clamp(roundHalf(Number(source.minRest?.hours ?? DEFAULT_RULES.minRest.hours)), 4, 24),
      strength: source.minRest?.strength === 'block' ? 'block' : 'prefer',
    },
    splitShift: {
      enabled: source.splitShift?.enabled ?? DEFAULT_RULES.splitShift.enabled,
      maxGapHours: clamp(
        roundHalf(Number(source.splitShift?.maxGapHours ?? DEFAULT_RULES.splitShift.maxGapHours)),
        1,
        12,
      ),
    },
    shiftLength: (() => {
      const minHours = clamp(
        roundHalf(Number(source.shiftLength?.minHours ?? DEFAULT_RULES.shiftLength.minHours)),
        1,
        12,
      );
      const maxHours = clamp(
        roundHalf(Number(source.shiftLength?.maxHours ?? DEFAULT_RULES.shiftLength.maxHours)),
        2,
        24,
      );
      return {
        enabled: source.shiftLength?.enabled ?? DEFAULT_RULES.shiftLength.enabled,
        minHours,
        maxHours: Math.max(minHours, maxHours),
      };
    })(),
    dailyMax: {
      enabled: source.dailyMax?.enabled ?? DEFAULT_RULES.dailyMax.enabled,
      hours: clamp(roundHalf(Number(source.dailyMax?.hours ?? DEFAULT_RULES.dailyMax.hours)), 4, 24),
    },
  };
}

/** Fills in rules and per-person skill fields for schedules saved before they existed. */
export function normaliseState(state: AppState): AppState {
  // Existing saves have no certificate list; start them on the built-in set.
  // An empty list is kept, so a manager who removes every certificate keeps it empty.
  const certifications = Array.isArray(state.certifications)
    ? state.certifications
        .filter(
          (cert) =>
            cert &&
            typeof cert.id === 'string' &&
            typeof cert.name === 'string' &&
            cert.name.trim(),
        )
        .map((cert) => ({
          id: cert.id,
          name: cert.name.trim(),
          short:
            typeof cert.short === 'string' && cert.short.trim()
              ? cert.short.trim()
              : cert.name.trim().slice(0, 3),
        }))
    : CERTIFICATIONS.map((cert) => ({ ...cert }));
  const known = new Set(certifications.map((cert) => cert.id));
  const knownLocations = new Set(state.locations.map((location) => location.id));
  const locations = state.locations.map((location) => ({
    ...location,
    weekStartsOn: location.weekStartsOn === 1 ? (1 as const) : (0 as const),
  }));
  // Saves made before the Sunday week start keep their plans keyed on Monday.
  // Copy those into the matching Sunday week so the manager's edits stay visible.
  const plans = { ...state.plans };
  if ((locations[0]?.weekStartsOn ?? 0) === 0) {
    for (const [week, plan] of Object.entries(state.plans)) {
      if (parseDate(week).getDay() !== 1) continue;
      const sunday = addDays(week, -1);
      if (!plan || plans[sunday]) continue;
      const dates = new Set(weekDates(sunday));
      plans[sunday] = {
        ...plan,
        weekStart: sunday,
        assignments: plan.assignments.filter((assignment) => dates.has(assignment.date)),
      };
    }
  }
  return {
    ...state,
    certifications,
    rules: normaliseRules(state.rules),
    locations,
    plans,
    employees: state.employees.map((employee) => {
      const locationIds = [
        ...new Set((employee.locationIds || []).filter((id) => knownLocations.has(id))),
      ];
      const savedHome =
        employee.homeLocationId && knownLocations.has(employee.homeLocationId)
          ? employee.homeLocationId
          : '';
      const homeLocationId = savedHome || locationIds[0] || state.locations[0]?.id || '';
      if (homeLocationId && !locationIds.includes(homeLocationId)) locationIds.unshift(homeLocationId);
      return {
        ...employee,
        homeLocationId,
        locationIds,
        availability: Array.isArray(employee.availability)
          ? Array.from({ length: 7 }, (_, index) => {
              const day = employee.availability[index];
              return day && typeof day === 'object'
                ? {
                    available: Boolean(day.available),
                    start: typeof day.start === 'string' ? day.start : '00:00',
                    end: typeof day.end === 'string' ? day.end : '23:59',
                  }
                : { available: false, start: '00:00', end: '23:59' };
            })
          : Array.from({ length: 7 }, () => ({ available: false, start: '00:00', end: '23:59' })),
        certifications: Array.isArray(employee.certifications)
          ? [
              ...new Set(
                employee.certifications.filter((id) => typeof id === 'string' && known.has(id)),
              ),
            ]
          : [],
        ...(employee.shiftRatings ? { shiftRatings: normaliseRatings(employee.shiftRatings) } : {}),
        employmentType: employee.employmentType === 'part-time' ||
        employee.employment === 'part-time' ||
        employee.employment === 'part' ||
        employee.partTime === true ||
        employee.fullTime === false
          ? 'part-time'
          : 'full-time',
        fullTime: !(employee.employmentType === 'part-time' ||
          employee.employment === 'part-time' ||
          employee.employment === 'part' ||
          employee.partTime === true ||
          employee.fullTime === false),
        partTime: employee.employmentType === 'part-time' ||
          employee.employment === 'part-time' ||
          employee.employment === 'part' ||
          employee.partTime === true ||
          employee.fullTime === false,
      };
    }),
    templates: state.templates.map((template) => ({
      ...template,
      locationIds: [
        ...new Set(templateLocationIds(template).filter((id) => knownLocations.has(id))),
      ],
      requires: Array.isArray(template.requires)
        ? [
            ...new Set(
              template.requires.filter((id) => typeof id === 'string' && known.has(id)),
            ),
          ]
        : [],
    })),
  };
}

/** Length of a shift in minutes, treating a finish before the start as overnight. */
export function shiftLengthMinutes(assignment: Assignment): number {
  const length = toMin(assignment.end) - toMin(assignment.start);
  return length > 0 ? length : length + 24 * 60;
}

/** Whole calendar days from one ISO date to another. */
export function daysApart(from: string, to: string): number {
  return Math.round((parseDate(to).getTime() - parseDate(from).getTime()) / 86400000);
}

/** Minutes since the epoch, so overnight shifts stay continuous across midnight. */
function absoluteMinutes(date: string, minutes: number): number {
  const parsed = parseDate(date);
  return Math.round(
    Date.UTC(parsed.getFullYear(), parsed.getMonth(), parsed.getDate()) / 60000,
  ) + minutes;
}

function spanMinutes(start: number, end: number): number {
  return end > start ? end - start : end + 24 * 60 - start;
}

export interface OtherShift {
  date: string;
  start: number;
  end: number;
}

export interface RestCheck {
  blocked: boolean;
  backToBack: boolean;
  /** Minutes short of the minimum rest target (0 when the rest is long enough). */
  shortfallMinutes: number;
  message: string;
}

/**
 * Checks a proposed shift against the rest rules. Used by the auto-scheduler
 * before it hands a shift to someone, so a blocking rule is never broken by
 * Auto-fill. `start` and `end` are minutes from midnight.
 */
export function checkRest(
  rules: SchedulingRules,
  date: string,
  start: number,
  end: number,
  others: OtherShift[],
): RestCheck {
  let blocked = false;
  let backToBack = false;
  let shortfallMinutes = 0;
  let message = '';

  const proposedStart = absoluteMinutes(date, start);
  const proposedEnd = proposedStart + spanMinutes(start, end);

  for (const other of others) {
    if (other.date === date) continue;
    const otherStart = absoluteMinutes(other.date, other.start);
    const otherEnd = otherStart + spanMinutes(other.start, other.end);
    let gap: number;
    if (otherEnd <= proposedStart) gap = proposedStart - otherEnd;
    else if (otherStart >= proposedEnd) gap = otherStart - proposedEnd;
    else continue; // Overlapping shifts are handled by the overlap rule.
    if (gap < 0) continue;

    const previousDay = otherStart < proposedStart && daysApart(other.date, date) === 1;
    if (rules.noBackToBack && previousDay && other.end >= LATE_FINISH && start <= EARLY_START) {
      blocked = true;
      backToBack = true;
      message = `Back-to-back: finishes at ${formatTime(toTime(other.end))} and starts again at ${formatTime(toTime(start))} the next morning.`;
    }

    if (rules.minRest.enabled && gap < rules.minRest.hours * 60) {
      const short = rules.minRest.hours * 60 - gap;
      if (short > shortfallMinutes) shortfallMinutes = short;
      if (rules.minRest.strength === 'block') blocked = true;
      if (!message) {
        message = `Only ${hoursLabel(gap)} between shifts — the rule asks for ${rules.minRest.hours} h.`;
      }
    }
  }

  return { blocked, backToBack, shortfallMinutes, message };
}

export type RuleId =
  | 'back-to-back'
  | 'rest'
  | 'split'
  | 'shift-length'
  | 'daily-max'
  | 'overlap'
  | 'consecutive-days';

export interface RuleIssue {
  id: string;
  assignmentId: string;
  employeeId: string;
  employeeName: string;
  date: string;
  rule: RuleId;
  severity: 'block' | 'prefer';
  message: string;
}

interface Placed {
  assignment: Assignment;
  absStart: number;
  length: number;
}

/**
 * Everything that breaks a switched-on rule in one week. Shifts from the
 * weeks either side are included so a Sunday-night finish and a Monday-morning
 * start are checked too.
 */
export function ruleIssues(
  state: AppState,
  weekStart: string,
  assignments: Assignment[],
  rulesInput?: SchedulingRules,
): RuleIssue[] {
  const rules = normaliseRules(rulesInput ?? state.rules);
  const currentIds = new Set(assignments.map((a) => a.id));
  const previous = state.plans[addDays(weekStart, -7)];
  const next = state.plans[addDays(weekStart, 7)];

  const all: Assignment[] = [...assignments];
  if (previous) {
    for (const a of previous.assignments) {
      if (a.date >= addDays(weekStart, -2)) all.push(a);
    }
  }
  if (next) {
    for (const a of next.assignments) {
      if (a.date <= addDays(weekStart, 8)) all.push(a);
    }
  }

  const byEmployee = new Map<string, Placed[]>();
  for (const assignment of all) {
    const placed: Placed = {
      assignment,
      absStart: daysApart(weekStart, assignment.date) * 1440 + toMin(assignment.start),
      length: shiftLengthMinutes(assignment),
    };
    const list = byEmployee.get(assignment.employeeId) || [];
    list.push(placed);
    byEmployee.set(assignment.employeeId, list);
  }

  const issues: RuleIssue[] = [];
  const nameOf = (employeeId: string) =>
    state.employees.find((e) => e.id === employeeId)?.name ?? 'Removed team member';

  for (const [employeeId, list] of byEmployee) {
    list.sort((a, b) => a.absStart - b.absStart);
    const employeeName = nameOf(employeeId);
    const push = (
      placed: Placed,
      rule: RuleId,
      severity: 'block' | 'prefer',
      message: string,
    ) => {
      issues.push({
        id: `${placed.assignment.id}-${rule}`,
        assignmentId: placed.assignment.id,
        employeeId,
        employeeName,
        date: placed.assignment.date,
        rule,
        severity,
        message,
      });
    };

    // A single shift that is too short or too long.
    for (const placed of list) {
      if (!currentIds.has(placed.assignment.id)) continue;
      if (!rules.shiftLength.enabled) continue;
      if (placed.length > rules.shiftLength.maxHours * 60) {
        push(
          placed,
          'shift-length',
          'block',
          `${hoursLabel(placed.length)} shift is over the ${rules.shiftLength.maxHours} h maximum.`,
        );
      } else if (placed.length < rules.shiftLength.minHours * 60) {
        push(
          placed,
          'shift-length',
          'prefer',
          `${hoursLabel(placed.length)} shift is under the ${rules.shiftLength.minHours} h minimum.`,
        );
      }
    }

    // Total hours in one calendar day.
    if (rules.dailyMax.enabled) {
      const days = new Map<string, { total: number; first: Placed }>();
      for (const placed of list) {
        if (!currentIds.has(placed.assignment.id)) continue;
        const entry = days.get(placed.assignment.date);
        if (entry) entry.total += placed.length;
        else days.set(placed.assignment.date, { total: placed.length, first: placed });
      }
      for (const entry of days.values()) {
        if (entry.total > rules.dailyMax.hours * 60) {
          push(
            entry.first,
            'daily-max',
            'block',
            `${hoursLabel(entry.total)} in one day is over the ${rules.dailyMax.hours} h daily maximum.`,
          );
        }
      }
    }

    // Days in a row.
    if (rules.maxConsecutiveDays.enabled) {
      const dates = [...new Set(
        list
          .filter((placed) => currentIds.has(placed.assignment.id))
          .map((placed) => placed.assignment.date),
      )].sort();
      let run: string[] = [];
      const flush = () => {
        if (run.length > rules.maxConsecutiveDays.days) {
          const placed = list.find(
            (item) => item.assignment.date === run[rules.maxConsecutiveDays.days],
          );
          if (placed) {
            push(
              placed,
              'consecutive-days',
              'block',
              `${run.length} days in a row — the limit is ${rules.maxConsecutiveDays.days}.`,
            );
          }
        }
      };
      for (const date of dates) {
        if (run.length && daysApart(run[run.length - 1], date) !== 1) {
          flush();
          run = [];
        }
        run.push(date);
      }
      flush();
    }

    // Pairs: rest between days, and split shifts within one day.
    for (let i = 0; i < list.length - 1; i += 1) {
      const earlier = list[i];
      const later = list[i + 1];
      if (
        !currentIds.has(earlier.assignment.id) &&
        !currentIds.has(later.assignment.id)
      ) {
        continue;
      }
      if (later.absStart < earlier.absStart + earlier.length) {
        if (rules.noOverlap) {
          const earlierText = `${formatTime(earlier.assignment.start)}–${formatTime(earlier.assignment.end)}`;
          const laterText = `${formatTime(later.assignment.start)}–${formatTime(later.assignment.end)}`;
          push(
            earlier,
            'overlap',
            'block',
            `Double-booked — overlaps the ${laterText} shift.`,
          );
          push(later, 'overlap', 'block', `Double-booked — overlaps the ${earlierText} shift.`);
        }
        continue;
      }
      const gap = later.absStart - (earlier.absStart + earlier.length);

      if (earlier.assignment.date === later.assignment.date) {
        if (gap === 0) continue;
        if (!rules.splitShift.enabled) {
          push(
            later,
            'split',
            'block',
            'Two shifts on the same day — split shifts are switched off.',
          );
        } else if (gap > rules.splitShift.maxGapHours * 60) {
          push(
            later,
            'split',
            'block',
            `Split shifts are ${hoursLabel(gap)} apart — the limit is ${rules.splitShift.maxGapHours} h.`,
          );
        }
        continue;
      }

      const dayGap = daysApart(earlier.assignment.date, later.assignment.date);
      const earlierEnd = earlier.absStart + earlier.length - daysApart(weekStart, earlier.assignment.date) * 1440;
      const laterStart = toMin(later.assignment.start);

      if (
        rules.noBackToBack &&
        dayGap === 1 &&
        earlierEnd >= LATE_FINISH &&
        laterStart <= EARLY_START
      ) {
        push(
          later,
          'back-to-back',
          'block',
          `Finishes at ${formatTime(toTime(earlierEnd))} and starts at ${formatTime(toTime(laterStart))} the next morning.`,
        );
      } else if (rules.minRest.enabled && gap < rules.minRest.hours * 60) {
        push(
          later,
          'rest',
          rules.minRest.strength,
          `Only ${hoursLabel(gap)} between shifts — the rule asks for ${rules.minRest.hours} h.`,
        );
      }
    }
  }

  return issues.sort((a, b) => (a.date === b.date ? a.employeeName.localeCompare(b.employeeName) : a.date.localeCompare(b.date)));
}
