import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AppState,
  Assignment,
  Employee,
  ExtraBlock,
  Location,
  Plan,
  RoleId,
  SchedulingRules,
  ShiftTemplate,
} from './types';
import { CERTIFICATIONS, LOCATION_COLORS, templateLocationIds } from './types';
import { seedState } from './lib/seed';
import { generateSchedule, uid } from './lib/scheduler';
import { addDays } from './lib/time';
import { normaliseState } from './lib/rules';
import { buildPresetShifts } from './lib/presets';
import { datesBetween, startOfWeek, toMin, toTime } from './lib/time';
import { api, ApiError } from './lib/api';
import { carryHotelStatus, reopenHotels, setHotelStatus } from './lib/publish';

export function newPlan(state: AppState, weekStart: string): Plan {
  const previousWeekStart = addDays(weekStart, -7);
  const previousWeekPlan = state.plans[previousWeekStart];
  return {
    weekStart,
    status: 'review',
    assignments: generateSchedule(state, weekStart, undefined, {
      previousWeekPlan,
    }),
    generatedAt: new Date().toISOString(),
  };
}

export interface ScheduleActions {
  regenerate(weekStart: string): void;
  /** Replace a week with a fresh rota seeded from the week before it. */
  rebuildFromPreviousWeek(weekStart: string): void;
  fillGaps(weekStart: string): void;
  autoFillGroup(weekStart: string, roles: RoleId[]): void;
  /** Publish every hotel, or only the hotels listed. */
  publish(weekStart: string, locationIds?: string[]): void;
  addAssignment(weekStart: string, assignment: Omit<Assignment, 'id'>): void;
  removeAssignment(weekStart: string, assignmentId: string): void;
  updateAssignment(
    weekStart: string,
    assignmentId: string,
    patch: { start: string; end: string },
  ): void;
  addEmployee(kind?: 'staff' | 'manager', role?: RoleId): void;
  saveEmployee(employee: Employee): void;
  deleteEmployee(employeeId: string): void;
  duplicateEmployee(employeeId: string): void;
  addCertification(name: string): void;
  removeCertification(certificationId: string): void;
  addLocation(name: string, presetId: string): void;
  saveLocation(location: Location): void;
  setWeekStartsOn(weekStartsOn: 0 | 1): void;
  deleteLocation(locationId: string): void;
  applyPreset(locationId: string, presetId: string): void;
  applyLaborSaver(
    weekStart: string,
    date: string,
    windows: { templateId: string; start: string; end: string }[],
  ): void;
  clearLaborSaver(weekStart: string, date: string): void;
  addTemplate(locationId: string): void;
  saveTemplate(template: ShiftTemplate): void;
  deleteTemplate(templateId: string): void;
  setCompanyName(name: string): void;
  saveRules(rules: SchedulingRules): void;
  submitVacation(request: {
    employeeId: string;
    start: string;
    end: string;
    note: string;
  }): void;
  decideVacation(requestId: string, status: 'approved' | 'denied'): void;
  addExtra(employeeId: string, block: Omit<ExtraBlock, 'id'>): void;
  removeExtra(employeeId: string, blockId: string): void;
}

export function useSchedule() {
  const [state, setState] = useState<AppState>(() => seedState());
  const [ready, setReady] = useState(false);
  const [syncNotice, setSyncNotice] = useState('');
  const revision = useRef(0);
  const loaded = useRef(false);
  const skipSave = useRef(false);
  const saveTimer = useRef<number | undefined>(undefined);
  const saving = useRef(false);
  const queued = useRef<AppState | null>(null);
  const persistRef = useRef<(next: AppState) => Promise<void>>(async () => {});

  const persist = useCallback(async (next: AppState) => {
    if (saving.current) {
      queued.current = next;
      return;
    }
    saving.current = true;
    try {
      const result = await api<{
        revision: number;
        /** Present when a shift was refused because of another hotel. */
        state?: AppState;
        conflicts?: { employeeId: string; date: string; start: string; end: string }[];
      }>('/api/state', {
        method: 'PUT',
        body: JSON.stringify({ state: next, baseRevision: revision.current }),
      });
      revision.current = result.revision;
      if (result.conflicts?.length) {
        // A shared team member was already working at another hotel at that time.
        // The server saved everything else and sent the rota back without those
        // shifts, so the screen matches what was actually saved.
        const names = [
          ...new Set(
            result.conflicts.map(
              (item) =>
                next.employees.find((employee) => employee.id === item.employeeId)?.name ||
                'A team member',
            ),
          ),
        ];
        if (result.state) {
          skipSave.current = true;
          setState(normaliseState(result.state));
        }
        setSyncNotice(
          `${names.join(', ')} ${names.length === 1 ? 'is' : 'are'} already booked at another hotel at that time, so ${
            result.conflicts.length === 1
              ? 'that shift was'
              : `those ${result.conflicts.length} shifts were`
          } not saved.`,
        );
      } else {
        setSyncNotice('');
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        const data = error.data as { state: AppState; revision: number };
        queued.current = null;
        revision.current = data.revision;
        skipSave.current = true;
        setState(normaliseState(data.state));
        setSyncNotice(
          'A staff request or another manager changed the rota. The latest version is loaded — check it before making more edits.',
        );
      } else if (error instanceof ApiError && error.status === 401) {
        setSyncNotice('Your manager session expired. Reload the page to sign in again.');
      } else {
        setSyncNotice('That change could not be saved. Check your connection and try again.');
      }
    } finally {
      saving.current = false;
      const nextQueued = queued.current;
      queued.current = null;
      if (nextQueued) persistRef.current(nextQueued);
    }
  }, []);
  persistRef.current = persist;

  useEffect(() => {
    let cancelled = false;

    async function load() {
      try {
        const result = await api<{ state: AppState | null; revision: number }>('/api/state');
        if (cancelled) return;
        revision.current = result.revision;
        if (result.state) {
          skipSave.current = true;
          setState(normaliseState(result.state));
          loaded.current = true;
          setReady(true);
          return;
        }
        // Save the seeded demo before showing the app, so the Access tab and
        // printed QR codes have a real server-side schedule to work from.
        const seed = normaliseState(seedState());
        skipSave.current = true;
        loaded.current = true;
        setState(seed);
        await persistRef.current(seed);
        setReady(true);
      } catch (error) {
        if (cancelled) return;
        if (error instanceof ApiError && error.status === 401) {
          window.location.reload();
          return;
        }
        setReady(true);
        setSyncNotice('Could not load the saved rota. Check your connection and reload the page.');
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!loaded.current) return;
    if (skipSave.current) {
      skipSave.current = false;
      return;
    }
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      void persistRef.current(state);
    }, 500);
    return () => {
      if (saveTimer.current) window.clearTimeout(saveTimer.current);
    };
  }, [state]);

  const refresh = useCallback(async () => {
    try {
      const result = await api<{ state: AppState | null; revision: number }>('/api/state');
      revision.current = result.revision;
      if (result.state) {
        skipSave.current = true;
        setState(normaliseState(result.state));
      }
      setSyncNotice('');
    } catch (error) {
      setSyncNotice(error instanceof Error ? error.message : 'Could not refresh the rota.');
    }
  }, []);

  const dismissSyncNotice = useCallback(() => setSyncNotice(''), []);

  const ensurePlan = useCallback((weekStart: string) => {
    setState((s) => {
      if (s.plans[weekStart]) return s;
      return { ...s, plans: { ...s.plans, [weekStart]: newPlan(s, weekStart) } };
    });
  }, []);

  const actions = useMemo<ScheduleActions>(
    () => ({
      regenerate(weekStart) {
        setState((s) => {
          const previous = s.plans[weekStart];
          return {
            ...s,
            plans: {
              ...s.plans,
              [weekStart]: carryHotelStatus(
                previous,
                {
                  weekStart,
                  status: 'review',
                  assignments: generateSchedule(s, weekStart, previous),
                  generatedAt: new Date().toISOString(),
                  overrides: previous?.overrides,
                },
                s.locations,
              ),
            },
          };
        });
      },

      rebuildFromPreviousWeek(weekStart) {
        setState((s) => {
          const previousWeekPlan = s.plans[addDays(weekStart, -7)];
          if (!previousWeekPlan) return s;
          return {
            ...s,
            plans: {
              ...s.plans,
              [weekStart]: {
                weekStart,
                status: 'review',
                assignments: generateSchedule(s, weekStart, undefined, { previousWeekPlan }),
                generatedAt: new Date().toISOString(),
              },
            },
          };
        });
      },

      fillGaps(weekStart) {
        setState((s) => {
          const previous = s.plans[weekStart];
          return {
            ...s,
            plans: {
              ...s.plans,
              [weekStart]: carryHotelStatus(
                previous,
                {
                  weekStart,
                  status: 'review',
                  assignments: generateSchedule(s, weekStart, previous, { keepAll: true, allowExtend: false }),
                  generatedAt: new Date().toISOString(),
                  overrides: previous?.overrides,
                },
                s.locations,
              ),
            },
          };
        });
      },

      autoFillGroup(weekStart, roles) {
        setState((s) => {
          const previous = s.plans[weekStart];
          return {
            ...s,
            plans: {
              ...s.plans,
              [weekStart]: carryHotelStatus(
                previous,
                {
                  weekStart,
                  status: 'review',
                  assignments: generateSchedule(s, weekStart, previous, { roles }),
                  generatedAt: new Date().toISOString(),
                  overrides: previous?.overrides,
                },
                s.locations,
              ),
            },
          };
        });
      },

      publish(weekStart, locationIds) {
        setState((s) => {
          const plan = s.plans[weekStart];
          if (!plan) return s;
          // No list means every hotel; otherwise only the hotels chosen go out.
          const targets = new Set(locationIds?.length ? locationIds : s.locations.map((l) => l.id));
          const assignments = plan.assignments.map((a) =>
            targets.has(a.locationId) ? { ...a, source: 'published' as const } : a,
          );
          return {
            ...s,
            plans: {
              ...s.plans,
              [weekStart]: {
                ...setHotelStatus(plan, [...targets], 'published', s.locations),
                assignments,
              },
            },
          };
        });
      },

      addAssignment(weekStart, assignment) {
        setState((s) => {
          const plan = s.plans[weekStart];
          if (!plan) return s;
          return {
            ...s,
            plans: {
              ...s.plans,
              [weekStart]: {
                ...reopenHotels(plan, [assignment.locationId], s.locations),
                assignments: [...plan.assignments, { ...assignment, id: uid('asg') }],
              },
            },
          };
        });
      },

      removeAssignment(weekStart, assignmentId) {
        setState((s) => {
          const plan = s.plans[weekStart];
          if (!plan) return s;
          return {
            ...s,
            plans: {
              ...s.plans,
              [weekStart]: {
                ...reopenHotels(
                  plan,
                  plan.assignments.filter((a) => a.id === assignmentId).map((a) => a.locationId),
                  s.locations,
                ),
                assignments: plan.assignments.filter((a) => a.id !== assignmentId),
              },
            },
          };
        });
      },

      updateAssignment(weekStart, assignmentId, patch) {
        setState((s) => {
          const plan = s.plans[weekStart];
          if (!plan) return s;
          const templates = new Map(s.templates.map((template) => [template.id, template]));
          const assignments = plan.assignments.map((assignment) => {
            if (assignment.id !== assignmentId) return assignment;
            const template = templates.get(assignment.templateId);
            const tags = new Set(assignment.tags);
            if (template && (patch.start !== template.start || patch.end !== template.end)) {
              tags.add('trimmed');
            } else {
              tags.delete('trimmed');
            }
            // A hand-tuned shift is locked so Auto-fill never overwrites it.
            tags.add('locked');
            const source = assignment.source === 'auto' ? 'manual' : assignment.source;
            return { ...assignment, ...patch, source, tags: [...tags] };
          });
          return {
            ...s,
            plans: {
              ...s.plans,
              [weekStart]: {
                ...reopenHotels(
                  plan,
                  plan.assignments.filter((a) => a.id === assignmentId).map((a) => a.locationId),
                  s.locations,
                ),
                assignments,
              },
            },
          };
        });
      },

      addEmployee(kind = 'staff', role = 'front-desk') {
        setState((s) => ({
          ...s,
          employees: [
            ...s.employees,
            {
              id: uid('emp'),
              name: kind === 'manager' ? 'New manager' : 'New team member',
              kind,
              employmentType: 'full-time',
              fullTime: true,
              partTime: false,
              employment: 'full-time',
              roles:
                kind === 'manager'
                  ? (['front-desk', 'breakfast', 'laundry', 'maintenance'] as RoleId[])
                  : [role],
              homeLocationId: s.locations[0]?.id,
              locationIds: s.locations.map((location) => location.id),
              targetHours: kind === 'manager' ? 0 : 32,
              maxHours: 40,
              driveMinutes: 10,
              availability: Array.from({ length: 7 }, () => ({
                available: kind === 'manager',
                start: '00:00',
                end: '23:59',
              })),
              shiftRatings:
                kind === 'manager'
                  ? { morning: 3, day: 3, evening: 3, night: 1 }
                  : undefined,
              extra: [],
            },
          ],
        }));
      },

      duplicateEmployee(employeeId) {
        setState((s) => {
          const employee = s.employees.find((item) => item.id === employeeId);
          if (!employee) return s;
          const copy: Employee = {
            ...employee,
            id: uid('emp'),
            name: `${employee.name} (copy)`,
            locationIds: [...employee.locationIds],
            homeLocationId: employee.homeLocationId,
            availability: employee.availability.map((day) => ({ ...day })),
            extra: employee.extra.map((block) => ({ ...block, id: uid('extra') })),
            certifications: [...(employee.certifications || [])],
            shiftRatings: employee.shiftRatings ? { ...employee.shiftRatings } : undefined,
          };
          return { ...s, employees: [...s.employees, copy] };
        });
      },

      saveEmployee(employee) {
        setState((s) => ({
          ...s,
          employees: s.employees.map((e) => (e.id === employee.id ? employee : e)),
        }));
      },

      deleteEmployee(employeeId) {
        setState((s) => {
          const plans: Record<string, Plan> = {};
          for (const [week, plan] of Object.entries(s.plans)) {
            plans[week] = {
              ...plan,
              assignments: plan.assignments.filter((a) => a.employeeId !== employeeId),
            };
          }
          return {
            ...s,
            employees: s.employees.filter((e) => e.id !== employeeId),
            requests: s.requests.filter((r) => r.employeeId !== employeeId),
            plans,
          };
        });
      },

      addCertification(name) {
        const label = name.trim();
        if (!label) return;
        setState((s) => {
          const list = Array.isArray(s.certifications)
            ? s.certifications
            : CERTIFICATIONS.map((cert) => ({ ...cert }));
          const base =
            label
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, '-')
              .replace(/^-+|-+$/g, '') || 'certificate';
          let id = base;
          let suffix = 2;
          while (list.some((cert) => cert.id === id)) id = `${base}-${suffix++}`;
          const short =
            label
              .split(/\s+/)
              .slice(0, 2)
              .map((word) => word[0]?.toUpperCase() || '')
              .join('') || label.slice(0, 3);
          return { ...s, certifications: [...list, { id, name: label, short }] };
        });
      },

      removeCertification(certificationId) {
        setState((s) => {
          const list = Array.isArray(s.certifications) ? s.certifications : CERTIFICATIONS;
          return {
            ...s,
            certifications: list.filter((cert) => cert.id !== certificationId),
            employees: s.employees.map((employee) => ({
              ...employee,
              certifications: (employee.certifications || []).filter(
                (id) => id !== certificationId,
              ),
            })),
            templates: s.templates.map((template) => ({
              ...template,
              requires: (template.requires || []).filter((id) => id !== certificationId),
            })),
          };
        });
      },

      addLocation(name, presetId) {
        setState((s) => {
          const location: Location = {
            id: uid('loc'),
            name: name.trim() || 'New hotel',
            color: LOCATION_COLORS[s.locations.length % LOCATION_COLORS.length],
          };
          return {
            ...s,
            locations: [...s.locations, location],
            templates: [
              ...s.templates,
              ...buildPresetShifts(location.id, presetId, () => uid('tpl')),
            ],
          };
        });
      },

      saveLocation(location) {
        setState((s) => ({
          ...s,
          locations: s.locations.map((l) => (l.id === location.id ? location : l)),
        }));
      },

      setWeekStartsOn(weekStartsOn) {
        setState((s) => ({
          ...s,
          locations: s.locations.map((location) => ({ ...location, weekStartsOn })),
        }));
      },

      deleteLocation(locationId) {
        setState((s) => {
          if (s.locations.length <= 1) return s;
          // Remove the hotel from shared standard shifts; only delete a shift
          // entirely when no other hotel uses it.
          const keptTemplates = s.templates
            .map((t) => ({
              ...t,
              locationIds: templateLocationIds(t).filter((id) => id !== locationId),
            }))
            .filter((t) => t.locationIds.length > 0);
          const keptIds = new Set(keptTemplates.map((t) => t.id));
          const removedTemplates = new Set(
            s.templates.filter((t) => !keptIds.has(t.id)).map((t) => t.id),
          );
          const plans: Record<string, Plan> = {};
          for (const [week, plan] of Object.entries(s.plans)) {
            plans[week] = {
              ...plan,
              assignments: plan.assignments.filter(
                (a) => a.locationId !== locationId && !removedTemplates.has(a.templateId),
              ),
            };
          }
          return {
            ...s,
            locations: s.locations.filter((l) => l.id !== locationId),
            templates: keptTemplates,
            employees: s.employees.map((e) => ({
              ...e,
              locationIds: e.locationIds.filter((id) => id !== locationId),
            })),
            plans,
          };
        });
      },

      applyLaborSaver(weekStart, date, windows) {
        setState((s) => {
          const plan = s.plans[weekStart];
          if (!plan || windows.length === 0) return s;
          const day = { ...(plan.overrides?.[date] || {}) };
          const byTemplate = new Map<string, { start: string; end: string }>();
          for (const window of windows) {
            day[window.templateId] = { start: window.start, end: window.end };
            byTemplate.set(window.templateId, { start: window.start, end: window.end });
          }
          const assignments = plan.assignments.map((assignment) => {
            if (assignment.date !== date) return assignment;
            const window = byTemplate.get(assignment.templateId);
            if (!window) return assignment;
            const start = Math.max(toMin(assignment.start), toMin(window.start));
            const end = Math.min(toMin(assignment.end), toMin(window.end));
            if (end <= start) return assignment;
            const tags = assignment.tags.includes('trimmed')
              ? assignment.tags
              : [...assignment.tags, 'trimmed' as const];
            return { ...assignment, start: toTime(start), end: toTime(end), tags };
          });
          return {
            ...s,
            plans: {
              ...s.plans,
              [weekStart]: {
                ...reopenHotels(
                  plan,
                  s.templates
                    .filter((template) => day[template.id])
                    .flatMap((template) => templateLocationIds(template)),
                  s.locations,
                ),
                assignments,
                overrides: { ...(plan.overrides || {}), [date]: day },
              },
            },
          };
        });
      },

      clearLaborSaver(weekStart, date) {
        setState((s) => {
          const plan = s.plans[weekStart];
          const day = plan?.overrides?.[date];
          if (!plan || !day) return s;
          const templates = new Map(s.templates.map((template) => [template.id, template]));
          const assignments = plan.assignments.map((assignment) => {
            if (assignment.date !== date || !day[assignment.templateId]) return assignment;
            const template = templates.get(assignment.templateId);
            if (!template) return assignment;
            return {
              ...assignment,
              start: template.start,
              end: template.end,
              tags: assignment.tags.filter((tag) => tag !== 'trimmed'),
            };
          });
          const overrides = { ...plan.overrides };
          delete overrides[date];
          return {
            ...s,
            plans: {
              ...s.plans,
              [weekStart]: {
                ...reopenHotels(
                  plan,
                  s.templates
                    .filter((template) => day[template.id])
                    .flatMap((template) => templateLocationIds(template)),
                  s.locations,
                ),
                assignments,
                overrides,
              },
            },
          };
        });
      },

      applyPreset(locationId, presetId) {
        setState((s) => {
          const remaining = s.templates
            .map((t) => ({
              ...t,
              locationIds: templateLocationIds(t).filter((id) => id !== locationId),
            }))
            .filter((t) => t.locationIds.length > 0);
          const keptIds = new Set(remaining.map((t) => t.id));
          const oldTemplates = new Set(
            s.templates.filter((t) => !keptIds.has(t.id)).map((t) => t.id),
          );
          const templates = [
            ...remaining,
            ...buildPresetShifts(locationId, presetId, () => uid('tpl')),
          ];
          const plans: Record<string, Plan> = {};
          for (const [week, plan] of Object.entries(s.plans)) {
            const assignments = plan.assignments.filter(
              (a) => a.locationId !== locationId && !oldTemplates.has(a.templateId),
            );
            plans[week] = {
              ...(assignments.length === plan.assignments.length
                ? plan
                : reopenHotels(plan, [locationId], s.locations)),
              assignments,
            };
          }
          return { ...s, templates, plans };
        });
      },

      addTemplate(locationId) {
        setState((s) => ({
          ...s,
          templates: [
            ...s.templates,
            {
              id: uid('tpl'),
              locationIds: [locationId],
              label: 'New shift',
              role: 'front-desk',
              weekdays: [1, 2, 3, 4, 5],
              start: '09:00',
              end: '17:00',
              headcount: 1,
            },
          ],
        }));
      },

      saveTemplate(template) {
        setState((s) => ({
          ...s,
          templates: s.templates.map((t) => (t.id === template.id ? template : t)),
        }));
      },

      deleteTemplate(templateId) {
        setState((s) => {
          const plans: Record<string, Plan> = {};
          for (const [week, plan] of Object.entries(s.plans)) {
            plans[week] = {
              ...plan,
              assignments: plan.assignments.filter((a) => a.templateId !== templateId),
            };
          }
          return { ...s, templates: s.templates.filter((t) => t.id !== templateId), plans };
        });
      },

      setCompanyName(name) {
        setState((s) => ({ ...s, companyName: name }));
      },

      saveRules(rules) {
        setState((s) => ({ ...s, rules }));
      },

      submitVacation(request) {
        setState((s) => ({
          ...s,
          requests: [
            ...s.requests,
            {
              id: uid('req'),
              employeeId: request.employeeId,
              start: request.start,
              end: request.end,
              note: request.note,
              status: 'pending',
              createdAt: new Date().toISOString(),
            },
          ],
        }));
      },

      decideVacation(requestId, status) {
        setState((s) => {
          const requests = s.requests.map((r) => (r.id === requestId ? { ...r, status } : r));
          if (status !== 'approved') return { ...s, requests };
          const request = requests.find((r) => r.id === requestId);
          if (!request) return { ...s, requests };

          const next = { ...s, requests };
          // Rebuild the weeks the leave touches, using the hotel's own week start so a
          // Monday-start hotel does not get a stray Sunday-keyed copy of the rota.
          const weekStartsOn: 0 | 1 = s.locations[0]?.weekStartsOn === 1 ? 1 : 0;
          const weeks = new Set(
            datesBetween(request.start, request.end).map((d) => startOfWeek(d, weekStartsOn)),
          );
          const plans = { ...s.plans };
          for (const week of weeks) {
            plans[week] = carryHotelStatus(
              plans[week],
              {
                weekStart: week,
                status: 'review',
                assignments: generateSchedule(next, week, plans[week]),
                generatedAt: new Date().toISOString(),
                overrides: plans[week]?.overrides,
              },
              next.locations,
            );
          }
          return { ...next, plans };
        });
      },

      addExtra(employeeId, block) {
        setState((s) => ({
          ...s,
          employees: s.employees.map((e) =>
            e.id === employeeId
              ? { ...e, extra: [...e.extra, { ...block, id: uid('extra') }] }
              : e,
          ),
        }));
      },

      removeExtra(employeeId, blockId) {
        setState((s) => ({
          ...s,
          employees: s.employees.map((e) =>
            e.id === employeeId
              ? { ...e, extra: e.extra.filter((x) => x.id !== blockId) }
              : e,
          ),
        }));
      },
    }),
    [],
  );

  return { state, actions, ensurePlan, ready, syncNotice, dismissSyncNotice, refresh };
}
