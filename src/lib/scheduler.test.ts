import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AppState, Assignment, DayAvailability, Employee, ShiftTemplate } from '../types';
import { DEFAULT_RULES } from './rules';
import { generateSchedule } from './scheduler';

// 2026-12-06 is a Sunday; the week after starts 2026-12-13.
const WEEK1 = '2026-12-06';
const WEEK2 = '2026-12-13';

function allWeek(start = '06:00', end = '22:00'): DayAvailability[] {
  return Array.from({ length: 7 }, () => ({ available: true, start, end }));
}

function staff(id: string, patch: Partial<Employee> = {}): Employee {
  return {
    id,
    name: id,
    kind: 'staff',
    roles: ['front-desk'],
    locationIds: ['hotel'],
    homeLocationId: 'hotel',
    targetHours: 40,
    maxHours: 40,
    availability: allWeek(),
    extra: [],
    ...patch,
  };
}

const manager: Employee = staff('boss', {
  kind: 'manager',
  managerLevel: 'all',
  roles: ['front-desk', 'breakfast', 'laundry', 'maintenance'],
  targetHours: 0,
  maxHours: 60,
});

function template(id: string, patch: Partial<ShiftTemplate> = {}): ShiftTemplate {
  return {
    id,
    locationIds: ['hotel'],
    label: id,
    role: 'front-desk',
    weekdays: [1],
    start: '07:00',
    end: '15:00',
    headcount: 1,
    ...patch,
  };
}

function hotel(employees: Employee[], templates: ShiftTemplate[]): AppState {
  return {
    companyName: 'Test Inn',
    rules: { ...DEFAULT_RULES },
    locations: [{ id: 'hotel', name: 'Test Inn', color: '#000' }],
    employees,
    templates,
    requests: [],
    plans: {},
  };
}

const managerShifts = (list: Assignment[]) => list.filter((a) => a.employeeId === 'boss');

test('a manager who covered a shift last week is not carried into next week', () => {
  const state = hotel([staff('ann'), manager], [template('fd')]);
  const lastWeek: Assignment = {
    id: 'a1',
    date: '2026-12-07',
    employeeId: 'boss',
    locationId: 'hotel',
    role: 'front-desk',
    templateId: 'fd',
    start: '07:00',
    end: '15:00',
    source: 'published',
    tags: ['manager'],
  };
  state.plans[WEEK1] = {
    weekStart: WEEK1,
    status: 'published',
    assignments: [lastWeek],
    generatedAt: '',
  };
  const next = generateSchedule(state, WEEK2, undefined, { previousWeekPlan: state.plans[WEEK1] });
  assert.equal(managerShifts(next).length, 0);
  assert.deepEqual(
    next.map((a) => [a.date, a.employeeId]),
    [['2026-12-14', 'ann']],
  );
});

test('shifts copied from a sent week are drafts that Regenerate can still change', () => {
  const state = hotel([staff('ann'), staff('ben')], [template('fd', { weekdays: [1, 2, 3] })]);
  const week1 = generateSchedule(state, WEEK1);
  state.plans[WEEK1] = {
    weekStart: WEEK1,
    status: 'published',
    assignments: week1.map((a) => ({ ...a, source: 'published' as const })),
    generatedAt: '',
  };
  const week2 = generateSchedule(state, WEEK2, undefined, { previousWeekPlan: state.plans[WEEK1] });
  assert.equal(week2.length, 3);
  assert.ok(week2.every((a) => a.source === 'auto'), 'copied shifts should be drafts');
  // Same people on the same shifts, one week later.
  assert.deepEqual(
    week2.map((a) => a.employeeId).sort(),
    week1.map((a) => a.employeeId).sort(),
  );
});

test('a copied shift is dropped when the person no longer does that job', () => {
  const state = hotel([staff('ann'), staff('ben'), manager], [template('fd')]);
  state.plans[WEEK1] = {
    weekStart: WEEK1,
    status: 'published',
    assignments: [
      {
        id: 'a1',
        date: '2026-12-07',
        employeeId: 'ann',
        locationId: 'hotel',
        role: 'front-desk',
        templateId: 'fd',
        start: '07:00',
        end: '15:00',
        source: 'published',
        tags: [],
      },
    ],
    generatedAt: '',
  };
  state.employees[0] = { ...state.employees[0], roles: ['breakfast'] };
  const next = generateSchedule(state, WEEK2, undefined, { previousWeekPlan: state.plans[WEEK1] });
  assert.deepEqual(
    next.map((a) => a.employeeId),
    ['ben'],
  );
});

test('staff swap shifts among themselves before a manager is called in', () => {
  // Ann can do breakfast and front desk; Ben only front desk. Ann prefers the
  // Monday desk shift, so a first pass hands it to her and runs her out of hours
  // before Tuesday breakfast, which only she can do. The swap gives Ben the desk.
  const state = hotel(
    [
      staff('ann', {
        roles: ['front-desk', 'breakfast'],
        maxHours: 8,
        targetHours: 8,
        preferredTemplateId: 'fd',
      }),
      staff('ben', { maxHours: 8, targetHours: 8 }),
      manager,
    ],
    [
      template('fd', { weekdays: [1] }),
      template('bk', { role: 'breakfast', weekdays: [2] }),
    ],
  );
  const week = generateSchedule(state, WEEK1);
  assert.equal(managerShifts(week).length, 0, JSON.stringify(week));
  const byShift = Object.fromEntries(week.map((a) => [a.templateId, a.employeeId]));
  assert.deepEqual(byShift, { fd: 'ben', bk: 'ann' });
});

test('a manager still covers a shift nobody on the team can take', () => {
  const state = hotel(
    [staff('ann', { maxHours: 8, targetHours: 8 }), manager],
    [template('fd', { weekdays: [1, 2] })],
  );
  const week = generateSchedule(state, WEEK1);
  assert.equal(week.length, 2);
  assert.equal(managerShifts(week).length, 1);
});

test('the most-days-in-a-row rule counts days worked at the end of last week', () => {
  const state = hotel(
    [staff('ann', { maxHours: 60 }), staff('ben', { targetHours: 8, maxHours: 60 })],
    [template('fd', { weekdays: [0, 1, 2, 3, 4, 5, 6] })],
  );
  state.rules = { ...state.rules, maxConsecutiveDays: { enabled: true, days: 5 } };
  // Ann worked Tuesday to Saturday last week: five days in a row.
  state.plans[WEEK1] = {
    weekStart: WEEK1,
    status: 'published',
    assignments: ['2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12'].map(
      (date, index) => ({
        id: `p${index}`,
        date,
        employeeId: 'ann',
        locationId: 'hotel',
        role: 'front-desk' as const,
        templateId: 'fd',
        start: '07:00',
        end: '15:00',
        source: 'published' as const,
        tags: [],
      }),
    ),
    generatedAt: '',
  };
  const week = generateSchedule(state, WEEK2);
  const sunday = week.find((a) => a.date === WEEK2);
  assert.equal(sunday?.employeeId, 'ben', 'Ann would be on a sixth day in a row');
});

test('a training shift stays a training shift when next week is seeded', () => {
  const state = hotel([staff('ann'), staff('ben')], [template('fd')]);
  const shift = (
    id: string,
    employeeId: string,
    tags: Assignment['tags'],
    note?: string,
  ): Assignment => ({
    id,
    date: '2026-12-07',
    employeeId,
    locationId: 'hotel',
    role: 'front-desk',
    templateId: 'fd',
    start: '07:00',
    end: '15:00',
    source: 'published',
    tags,
    note,
  });
  state.plans[WEEK1] = {
    weekStart: WEEK1,
    status: 'published',
    assignments: [
      shift('a1', 'ann', []),
      shift('a2', 'ben', ['training'], 'Training alongside ann'),
    ],
    generatedAt: '',
  };
  const next = generateSchedule(state, WEEK2, undefined, { previousWeekPlan: state.plans[WEEK1] });
  const trainee = next.find((a) => a.employeeId === 'ben');
  assert.ok(trainee, JSON.stringify(next));
  assert.deepEqual(trainee.tags, ['training'], 'the trainee is not turned into ordinary cover');
  assert.equal(trainee.note, 'Training alongside ann');
  const trainer = next.find((a) => a.employeeId === 'ann');
  assert.ok(trainer, 'the shift being trained on is still carried');
  assert.deepEqual(trainer.tags, []);
});
