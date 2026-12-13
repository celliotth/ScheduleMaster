import { Fragment, useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import type { AppState, Language, Plan, ShiftTemplate } from '../types';
import {
  ROLES,
  RoleId,
  certificationName,
  certificationsFor,
  roleColor,
  roleName,
  templateLocationIds,
} from '../types';
import {
  formatWeekLang,
  monthDayLang,
  roleNameLang,
  t,
  weekdayShortLang,
} from '../lib/i18n';
import type { ScheduleActions } from '../store';
import { api } from '../lib/api';
import type { CycleInfo } from '../lib/accessTypes';
import { assignableEmployees, hoursSummary, isOnVacation, type UncoveredGap } from '../lib/scheduler';
import type { RuleIssue } from '../lib/rules';
import { hotelStatus, isHotelPublished } from '../lib/publish';
import LaborSaverPanel from './LaborSaverPanel';
import HousekeepingPanel from './HousekeepingPanel';
import {
  addDays,
  decimalHours,
  formatTime,
  hoursLabel,
  toISODate,
  toMin,
  weekDates,
  weekdayOf,
} from '../lib/time';

interface Props {
  state: AppState;
  weekStart: string;
  plan: Plan;
  gaps: UncoveredGap[];
  ruleIssues: RuleIssue[];
  onOpenRules: () => void;
  actions: ScheduleActions;
  language: Language;
}

  const TAG_LABELS: Record<string, string> = {
  overtime: 'Overtime',
  extended: 'Extended',
  extra: 'Extra hrs',
  split: 'Split',
  manager: 'Manager',
  trimmed: 'Trimmed',
  traded: 'Traded',
  locked: 'Locked',
  training: 'Training',
};

function GapCell({
  state,
  gap,
  onAssign,
}: {
  state: AppState;
  gap: UncoveredGap;
  onAssign: (employeeId: string, start: string, end: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const options = open ? assignableEmployees(state, gap) : [];

  return (
    <div className="gap-cell">
      <div className="gap-cell-head">
        <span>Needs cover</span>
        <span className="gap-cell-time">
          {formatTime(gap.start)}–{formatTime(gap.end)}
        </span>
      </div>
      <p className="gap-cell-reason">{gap.reason}</p>
      <button className="mini-btn no-print" onClick={() => setOpen((v) => !v)}>
        {open ? 'Close' : 'Assign'}
      </button>
      {open && (
        <div className="gap-cell-options no-print">
          {options.length === 0 && (
            <span className="gap-cell-empty">
              Nobody available. Add availability under Team, or adjust the shift.
            </span>
          )}
          {options.map((o) => {
            const busyToday = Object.values(state.plans).some((plan) =>
              (plan.assignments || []).some(
                (a) => a.employeeId === o.employeeId && a.date === gap.date,
              ),
            );
            return (
            <button
              key={`${o.employeeId}-${o.start}-${o.end}`}
              className={[busyToday ? 'gap-option-busy' : '', o.restWarning ? 'gap-option-rest' : '']
                .filter(Boolean)
                .join(' ')}
              onClick={() => {
                onAssign(o.employeeId, o.start, o.end);
                setOpen(false);
              }}
            >
              <strong>{o.name}</strong>
              <span>
                {formatTime(o.start)}–{formatTime(o.end)}
                {o.extra ? ' · extra' : ''}
                {o.kind === 'manager' ? ' · manager cover' : ''}
                {o.rating >= 4 ? ` · ${o.ratingLabel.toLowerCase()} here` : ''}
                {o.rating <= 2 ? ` · ${o.ratingLabel.toLowerCase()} here` : ''}
                {o.driveMinutes > 0 ? ` · ${o.driveMinutes} min drive` : ''}
              </span>
            </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default function ScheduleView({
  state,
  weekStart,
  plan,
  gaps,
  ruleIssues,
  onOpenRules,
  actions,
  language,
}: Props) {
  const lang = language;
  const locations = state.locations;
  const [filter, setFilter] = useState('all');
  const [layout, setLayout] = useState<'grid' | 'list'>(() => {
    try {
      return localStorage.getItem('schedulemaster.view') === 'list' ? 'list' : 'grid';
    } catch {
      return 'grid';
    }
  });
  const [listGroup, setListGroup] = useState<'location' | 'type'>('location');
  const [highlightEmployeeId, setHighlightEmployeeId] = useState('');
  const [highlightRuleShifts, setHighlightRuleShifts] = useState(false);
  const [highlightConflictShifts, setHighlightConflictShifts] = useState(false);
  const [collapsedRoles, setCollapsedRoles] = useState<Set<string>>(new Set());
  const [collapsedHours, setCollapsedHours] = useState<Set<string>>(new Set());
  const [trainingOpenFor, setTrainingOpenFor] = useState<string | null>(null);
  const [conflictsIgnored, setConflictsIgnored] = useState(
    () => localStorage.getItem(`schedulemaster.ignoredConflicts.${weekStart}`) === '1',
  );
  useEffect(() => {
    setConflictsIgnored(
      localStorage.getItem(`schedulemaster.ignoredConflicts.${weekStart}`) === '1',
    );
  }, [weekStart]);
  const [editingId, setEditingId] = useState('');
  const [editDraft, setEditDraft] = useState({ start: '', end: '' });
  const [cycles, setCycles] = useState<CycleInfo[]>([]);
  const [helpOpen, setHelpOpen] = useState(() => {
    try {
      return localStorage.getItem('schedulemaster.help') !== 'done';
    } catch {
      return true;
    }
  });

  useEffect(() => {
    if (filter !== 'all' && !locations.some((l) => l.id === filter)) setFilter('all');
  }, [filter, locations]);

  useEffect(() => {
    // Load the current codes even for a draft so the QR is ready the moment the
    // manager publishes and prints; the print block itself only appears when
    // the week is published.
    let cancelled = false;
    api<{ cycles: CycleInfo[] }>('/api/access/cycles')
      .then((result) => {
        if (!cancelled) setCycles(result.cycles);
      })
      .catch(() => {
        if (!cancelled) setCycles([]);
      });
    return () => {
      cancelled = true;
    };
  }, [plan.status, state.locations.length]);

  const dates = weekDates(weekStart);
  const visibleLocations = locations.filter((l) => filter === 'all' || l.id === filter);
  // Each hotel can be published on its own: a hotel tab shows that hotel's status.
  const viewStatus = filter === 'all' ? plan.status : hotelStatus(plan, filter);
  const summary = hoursSummary(state, weekStart, plan.assignments);
  const totalScheduled = plan.assignments.reduce((sum, a) => {
    const start = toMin(a.start);
    const end = toMin(a.end);
    return sum + (end > start ? end - start : end + 24 * 60 - start);
  }, 0);
  const today = toISODate(new Date());

  const nameOf = (id: string) => state.employees.find((e) => e.id === id)?.name ?? 'Removed';
  const locName = (id: string) => state.locations.find((l) => l.id === id)?.name ?? '';
  const templatesFor = (locationId: string) =>
    state.templates
      .filter((t) => templateLocationIds(t).includes(locationId))
      .sort((a, b) => toMin(a.start) - toMin(b.start));
  const conflictIds = new Set(
    ruleIssues.filter((issue) => issue.rule === 'overlap').map((issue) => issue.assignmentId),
  );
  const conflictEmployeeIds = new Set(
    ruleIssues.filter((issue) => issue.rule === 'overlap').map((issue) => issue.employeeId),
  );
  // Assignment ids to highlight for rule conflicts, including the other shift in an
  // overlapping pair so both sides light up.
  const ruleHighlightIds = new Set(ruleIssues.map((issue) => issue.assignmentId));
  for (const a of plan.assignments) {
    if (!ruleHighlightIds.has(a.id)) continue;
    for (const b of plan.assignments) {
      if (a.id === b.id || a.employeeId !== b.employeeId) continue;
      const aStart = new Date(a.date + 'T00:00:00').getTime() + toMin(a.start) * 60000;
      const aLen =
        toMin(a.end) > toMin(a.start)
          ? toMin(a.end) - toMin(a.start)
          : toMin(a.end) + 24 * 60 - toMin(a.start);
      const bStart = new Date(b.date + 'T00:00:00').getTime() + toMin(b.start) * 60000;
      const bLen =
        toMin(b.end) > toMin(b.start)
          ? toMin(b.end) - toMin(b.start)
          : toMin(b.end) + 24 * 60 - toMin(b.start);
      const aEnd = aStart + aLen * 60000;
      const bEnd = bStart + bLen * 60000;
      if (aStart < bEnd && bStart < aEnd) ruleHighlightIds.add(b.id);
    }
  }
  const otEmployeeIds = new Set(
    summary.filter((row) => row.scheduledMin > row.maxMin).map((row) => row.employeeId),
  );
  const ruleIssueAssignmentIds = new Set(ruleIssues.map((issue) => issue.assignmentId));
  const isOvernight = (start: string, end: string) => toMin(end) <= toMin(start);

  function beginTimeEdit(assignment: { id: string; start: string; end: string }) {
    setEditingId(assignment.id);
    setEditDraft({ start: assignment.start, end: assignment.end });
  }

  function cancelTimeEdit() {
    setEditingId('');
  }

  function saveTimeEdit() {
    const { start, end } = editDraft;
    if (!/^\d{2}:\d{2}$/.test(start) || !/^\d{2}:\d{2}$/.test(end) || start === end) {
      window.alert('Choose a start and end time that are different. An end before the start means overnight.');
      return;
    }
    actions.updateAssignment(weekStart, editingId, { start, end });
    setEditingId('');
  }

  function timeEditor() {
    return (
      <div className="chip-editor no-print" onClick={(event) => event.stopPropagation()}>
        <input
          type="time"
          value={editDraft.start}
          aria-label="Shift start"
          onChange={(event) => setEditDraft((draft) => ({ ...draft, start: event.target.value }))}
        />
        <span>–</span>
        <input
          type="time"
          value={editDraft.end}
          aria-label="Shift end"
          onChange={(event) => setEditDraft((draft) => ({ ...draft, end: event.target.value }))}
        />
        <button className="btn tiny primary" type="button" onClick={saveTimeEdit}>
          Save
        </button>
        <button className="btn tiny ghost" type="button" onClick={cancelTimeEdit}>
          Cancel
        </button>
        <span className="chip-editor-note">This shift only — the standard shift stays the same.</span>
      </div>
    );
  }

  function changeLayout(next: 'grid' | 'list') {
    setLayout(next);
    try {
      localStorage.setItem('schedulemaster.view', next);
    } catch {
      // A blocked storage area only means the choice is not remembered.
    }
  }

  function renderAssignmentList() {
    const visible = plan.assignments.filter(
      (assignment) => filter === 'all' || assignment.locationId === filter,
    );
    const sorted = [...visible].sort((a, b) =>
      a.date === b.date ? toMin(a.start) - toMin(b.start) : a.date.localeCompare(b.date),
    );
    const kindOf = (employeeId: string) =>
      state.employees.find((employee) => employee.id === employeeId)?.kind;
    const orderedRoles = ROLES.slice().sort(
      (a, b) => scheduleRoleOrder(a.id) - scheduleRoleOrder(b.id),
    );
    const typeGroups = [
      { key: 'manager', label: t(lang, 'manager'), color: '#6b5b4a' },
      ...orderedRoles.map((role) => ({
        key: role.id,
        label: roleNameLang(lang, role.id),
        color: role.color,
      })),
    ];

    const groups =
      listGroup === 'location'
        ? visibleLocations.map((loc) => ({
            key: loc.id,
            label: loc.name,
            color: loc.color,
            rows: sorted.filter((assignment) => assignment.locationId === loc.id),
          }))
        : typeGroups
            .map((group) => ({
              ...group,
              rows: sorted.filter((assignment) =>
                group.key === 'manager'
                  ? kindOf(assignment.employeeId) === 'manager'
                  : kindOf(assignment.employeeId) !== 'manager' && assignment.role === group.key,
              ),
            }))
            .filter((group) => group.rows.length > 0);

    if (sorted.length === 0) {
      return (
        <p className="muted assignment-empty">{t(lang, 'noShifts')}</p>
      );
    }

    return (
      <div className="assignment-list">
        {groups.map((group) => (
          <section className="assignment-group" key={group.key}>
            <header className="assignment-group-head">
              <span className="loc-dot" style={{ background: group.color }} />
              <h3>{group.label}</h3>
              <span className="muted small">
                {group.rows.length} {t(lang, 'shifts')}
              </span>
            </header>
            {group.rows.length === 0 ? (
              <p className="muted small assignment-empty">{t(lang, 'noShiftsHere')}</p>
            ) : (
              <div className="assignment-rows">
                {group.rows.map((assignment) => {
                  const conflict = conflictIds.has(assignment.id);
                  const template = state.templates.find(
                    (item) => item.id === assignment.templateId,
                  );
                  return (
                    <article
                      key={assignment.id}
                      className={`assignment-row ${conflict ? 'assignment-row-conflict' : ''} ${
                        editingId === assignment.id ? 'assignment-row-editing' : ''
                      }`}
                      onClick={() => {
                        if (editingId !== assignment.id) beginTimeEdit(assignment);
                      }}
                      title={editingId === assignment.id ? undefined : 'Click to fine-tune this shift’s times'}
                    >
                      {editingId === assignment.id ? (
                        <div
                          className="assignment-edit no-print"
                          onClick={(event) => event.stopPropagation()}
                        >
                          <label>
                            Start
                            <input
                              type="time"
                              value={editDraft.start}
                              onChange={(event) =>
                                setEditDraft((draft) => ({ ...draft, start: event.target.value }))
                              }
                            />
                          </label>
                          <label>
                            End
                            <input
                              type="time"
                              value={editDraft.end}
                              onChange={(event) =>
                                setEditDraft((draft) => ({ ...draft, end: event.target.value }))
                              }
                            />
                          </label>
                          <button className="btn tiny primary" type="button" onClick={saveTimeEdit}>
                            Save
                          </button>
                          <button className="btn tiny ghost" type="button" onClick={cancelTimeEdit}>
                            Cancel
                          </button>
                          <span className="chip-editor-note">
                            This shift only — the standard shift stays the same.
                          </span>
                        </div>
                      ) : (
                        <>
                          <div className="assignment-when">
                            <strong>
                              {weekdayShortLang(lang, assignment.date)}{' '}
                              {monthDayLang(lang, assignment.date)}
                            </strong>
                            <span>
                              {formatTime(assignment.start)}–{formatTime(assignment.end)}
                              {isOvernight(assignment.start, assignment.end) && (
                                <em className="overnight-note"> {t(lang, 'overnight')}</em>
                              )}
                            </span>
                          </div>
                          <div className="assignment-who">
                            <strong>{nameOf(assignment.employeeId)}</strong>
                            <span>
                              {listGroup === 'location'
                                ? `${roleNameLang(lang, assignment.role)} · ${template?.label ?? assignment.role}`
                                : locName(assignment.locationId)}
                            </span>
                          </div>
                          {conflict && (
                            <span className="assignment-flag">{t(lang, 'overlap')}</span>
                          )}
                          <button
                            className="chip-remove no-print"
                            title={t(lang, 'removeShift')}
                            aria-label={`${t(lang, 'removeShift')} — ${nameOf(assignment.employeeId)} ${assignment.date}`}
                            onClick={(event) => {
                              event.stopPropagation();
                              actions.removeAssignment(weekStart, assignment.id);
                            }}
                          >
                            ×
                          </button>
                        </>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        ))}
      </div>
    );
  }
  const viewName = filter === 'all' ? t(lang, 'allLocations') : locName(filter);
  const cycleFor = (locationId: string) => cycles.find((cycle) => cycle.locationId === locationId);

  function autoFillWeek() {
    const auto = plan.assignments.filter((assignment) => assignment.source === 'auto').length;
    const manual = plan.assignments.length - auto;
    const rebuild = auto
      ? `This rebuilds ${auto} auto-assigned shift${auto === 1 ? '' : 's'}`
      : 'This fills every open shift it can';
    const keep = manual
      ? ` Your ${manual} hand-made shift${manual === 1 ? '' : 's'} stay in place.`
      : '';
    if (window.confirm(`Auto-fill the whole week? ${rebuild}.${keep}`)) {
      actions.regenerate(weekStart);
    }
  }

  function fillGapsOnly() {
    if (window.confirm('Fill only the open gaps? Existing shifts, including auto-assigned ones and any you have adjusted, stay as they are.')) {
      actions.fillGaps(weekStart);
    }
  }

  function rebuildFromLastWeek() {
    if (
      window.confirm(
        "Rebuild this week from last week's rota? Every shift in this week is replaced: last week's team is copied forward, then any open shifts are filled.",
      )
    ) {
      actions.rebuildFromPreviousWeek(weekStart);
    }
  }

  function dismissGuide() {
    try {
      localStorage.setItem('schedulemaster.help', 'done');
    } catch {
      // Ignore blocked storage — the guide just stays available.
    }
    setHelpOpen(false);
  }

  interface DisplayRow {
    key: string;
    label: string;
    role: RoleId;
    templates: ShiftTemplate[];
  }

  /** Schedule grid order: Breakfast, Front Desk, Maintenance, then Housekeeping. */
  const SCHEDULE_ROLE_ORDER: RoleId[] = ['breakfast', 'front-desk', 'maintenance', 'laundry'];
  function scheduleRoleOrder(role: RoleId): number {
    const index = SCHEDULE_ROLE_ORDER.indexOf(role);
    return index === -1 ? SCHEDULE_ROLE_ORDER.length : index;
  }

  function mergeDisplayRows(templates: ShiftTemplate[]): DisplayRow[] {
    const groups = new Map<string, DisplayRow>();
    for (const template of templates) {
      const key = `${template.role}::${template.label.trim().toLowerCase()}`;
      const existing = groups.get(key);
      if (existing) existing.templates.push(template);
      else
        groups.set(key, {
          key,
          label: template.label,
          role: template.role,
          templates: [template],
        });
    }
    return [...groups.values()]
      .map((row) => ({
        ...row,
        templates: [...row.templates].sort((a, b) => toMin(a.start) - toMin(b.start)),
      }))
      .sort(
        (a, b) =>
          scheduleRoleOrder(a.role) - scheduleRoleOrder(b.role) ||
          toMin(a.templates[0].start) - toMin(b.templates[0].start),
      );
  }

  function renderRow(row: DisplayRow, locationId: string) {
    const templates = row.templates;
    const location = locations.find((l) => l.id === locationId);
    const combined = filter === 'all';
    return (
      <tr key={row.key}>
        <th className="rowhead" scope="row">
          <span className="row-role" style={{ background: roleColor(row.role) }} />
          <span className="row-label">
            {combined ? (
              <>
                {row.label} —{' '}
                <span className="row-location" style={{ color: location?.color }}>
                  {location?.name}
                </span>
              </>
            ) : (
              row.label
            )}
          </span>
          {!combined && (
          <span className="row-meta">
            {templates.map((template, index) => (
              <span key={template.id}>
                {index > 0 ? ' · ' : ''}
                {formatTime(template.start)}–{formatTime(template.end)}
              </span>
            ))}
            {templates[0].headcount > 1 ? ` · ${templates[0].headcount} people` : ''}
          </span>
          )}
        </th>
        {dates.map((date) => {
          const dayTemplate = templates.find((template) =>
            template.weekdays.includes(weekdayOf(date)),
          );
          if (!dayTemplate) {
            return <td key={date} className="cell cell-off" aria-label="No shift" />;
          }
          const assigned = plan.assignments
            .filter(
              (a) =>
                a.date === date &&
                templates.some((template) => template.id === a.templateId) &&
                a.locationId === locationId,
            )
            .sort((a, b) => toMin(a.start) - toMin(b.start));
          const cellGaps = gaps.filter(
            (g) =>
              g.date === date &&
              templates.some((template) => template.id === g.templateId) &&
              g.locationId === locationId,
          );
          return (
            <td
              key={date}
              className={`cell ${cellGaps.length ? 'cell-has-gap' : ''} ${
                assigned.some((a) => conflictIds.has(a.id)) ? 'cell-conflict' : ''
              }`}
            >
              <div className="cell-stack">
                {assigned.map((a) => (
                  <div
                    className={`chip ${
                      conflictIds.has(a.id)
                        ? 'chip-conflict'
                        : otEmployeeIds.has(a.employeeId)
                          ? 'chip-ot'
                          : ruleIssueAssignmentIds.has(a.id)
                            ? 'chip-rule'
                            : ''
                    } ${highlightEmployeeId === a.employeeId ? 'chip-highlight' : ''} ${
                      (highlightRuleShifts && ruleHighlightIds.has(a.id)) ||
                      (highlightConflictShifts && conflictIds.has(a.id))
                        ? 'chip-gray'
                        : ''
                    }`}
                    key={a.id}
                    onClick={() => {
                      if (editingId !== a.id) beginTimeEdit(a);
                    }}
                    title={
                      conflictIds.has(a.id)
                        ? 'This person is double-booked — adjust or remove one shift.'
                        : 'Click to fine-tune this one shift’s times'
                    }
                  >
                    <div className="chip-name">{nameOf(a.employeeId)}</div>
                    {editingId === a.id ? (
                      timeEditor()
                    ) : (
                      <>
                        <div className="chip-time">
                          {formatTime(a.start)}–{formatTime(a.end)}
                          {isOvernight(a.start, a.end) && (
                            <em className="overnight-note"> {t(lang, 'overnight')}</em>
                          )}
                        </div>
                        {a.tags.length > 0 && (
                          <div className="tags">
                            {a.tags.map((tag) => (
                              <span className={`tag tag-${tag}`} key={tag}>
                                {TAG_LABELS[tag] ?? tag}
                              </span>
                            ))}
                          </div>
                        )}
                        <button
                          type="button"
                          className="chip-train no-print"
                          title="Add a trainee to this shift"
                          onClick={(event) => {
                            event.stopPropagation();
                            setTrainingOpenFor((cur) => (cur === a.id ? null : a.id));
                          }}
                        >
                          + Train
                        </button>
                        {trainingOpenFor === a.id && (
                          <div className="chip-train-menu no-print" onClick={(event) => event.stopPropagation()}>
                            {state.employees.filter((emp) => {
                              if (!emp.roles.includes(a.role)) return false;
                              if (!emp.locationIds.includes(a.locationId)) return false;
                              if (emp.terminationDate && a.date > emp.terminationDate) return false;
                              if (isOnVacation(state, emp.id, a.date)) return false;
                              const already = plan.assignments.some(
                                (x) =>
                                  x.employeeId === emp.id &&
                                  x.date === a.date &&
                                  x.locationId === a.locationId &&
                                  x.templateId === a.templateId &&
                                  x.start === a.start &&
                                  x.end === a.end,
                              );
                              return !already;
                            }).length === 0 ? (
                              <span className="chip-train-empty">No one available to train.</span>
                            ) : (
                              state.employees
                                .filter((emp) => {
                                  if (!emp.roles.includes(a.role)) return false;
                                  if (!emp.locationIds.includes(a.locationId)) return false;
                                  if (emp.terminationDate && a.date > emp.terminationDate) return false;
                                  if (isOnVacation(state, emp.id, a.date)) return false;
                                  const already = plan.assignments.some(
                                    (x) =>
                                      x.employeeId === emp.id &&
                                      x.date === a.date &&
                                      x.locationId === a.locationId &&
                                      x.templateId === a.templateId &&
                                      x.start === a.start &&
                                      x.end === a.end,
                                  );
                                  return !already;
                                })
                                .map((emp) => (
                                  <button
                                    key={emp.id}
                                    type="button"
                                    className="chip-train-option"
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      actions.addAssignment(weekStart, {
                                        date: a.date,
                                        employeeId: emp.id,
                                        locationId: a.locationId,
                                        role: a.role,
                                        templateId: a.templateId,
                                        start: a.start,
                                        end: a.end,
                                        source: 'manual',
                                        tags: ['training'],
                                        note: `Training alongside ${nameOf(a.employeeId)}`,
                                      });
                                      setTrainingOpenFor(null);
                                    }}
                                  >
                                    {emp.name}
                                  </button>
                                ))
                            )}
                          </div>
                        )}
                        <button
                          className="chip-edit no-print"
                          title="Adjust this shift’s times"
                          aria-label={`Adjust ${nameOf(a.employeeId)}’s times`}
                          onClick={(event) => {
                            event.stopPropagation();
                            beginTimeEdit(a);
                          }}
                        >
                          ✎
                        </button>
                        <button
                          className="chip-remove no-print"
                          title="Remove this shift"
                          aria-label={`Remove ${nameOf(a.employeeId)} from ${row.label}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            actions.removeAssignment(weekStart, a.id);
                          }}
                        >
                          ×
                        </button>
                      </>
                    )}
                  </div>
                ))}
                {cellGaps.map((g) => (
                  <GapCell
                    key={g.id}
                    state={state}
                    gap={g}
                    onAssign={(employeeId, start, end) =>
                      actions.addAssignment(weekStart, {
                        date: g.date,
                        employeeId,
                        locationId: g.locationId,
                        role: g.role,
                        templateId: g.templateId,
                        start,
                        end,
                        source: 'manual',
                        tags: [],
                        note: 'Assigned by manager',
                      })
                    }
                  />
                ))}
              </div>
            </td>
          );
        })}
      </tr>
    );
  }

  return (
    <div className="schedule-view">
      <div className="print-header">
        <div>
          <h1>{state.companyName}</h1>
          <p>
            {viewName} · {t(lang, 'weeklyStaffSchedule')} · {formatWeekLang(lang, weekStart)}
          </p>
        </div>
        <div className="print-meta">
          <span>{viewStatus === 'published' ? t(lang, 'published') : t(lang, 'draft')}</span>
          <span>
            {t(lang, 'printed')}{' '}
            {new Date().toLocaleDateString(lang === 'es' ? 'es-ES' : 'en-US')}
          </span>
        </div>
      </div>

      {visibleLocations.some((loc) => isHotelPublished(plan, loc.id)) && cycles.length > 0 && (
        <div className="print-qr-row">
          {visibleLocations.map((loc) => {
            const cycle = cycleFor(loc.id);
            if (!cycle || !isHotelPublished(plan, loc.id)) return null;
            return (
              <div className="print-qr-card" key={loc.id}>
                <QRCodeSVG
                  value={`${window.location.origin}/s/${cycle.token}`}
                  size={84}
                  level="M"
                  marginSize={2}
                  bgColor="#ffffff"
                  fgColor="#1d2b2c"
                />
                <div className="print-qr-copy">
                  <span className="print-qr-title">{t(lang, 'staffSignIn')}</span>
                  <strong>{loc.name}</strong>
                  <span>{t(lang, 'scanLiveRota')}</span>
                  <span>
                    {t(lang, 'codeValidUntil')}{' '}
                    {new Date(cycle.endsAt).toLocaleDateString(lang === 'es' ? 'es-ES' : 'en-US')}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className="sheet-toolbar no-print">
        <div>
          <h2>{t(lang, 'weeklyRota')}</h2>
          <p className="muted">
            {viewStatus === 'published' ? t(lang, 'publishedBlurb') : t(lang, 'draftBlurb')}
          </p>
        </div>
        <div className="sheet-view-controls">
          <span className="viewing-chip">
            <span className="viewing-label">{t(lang, 'viewing')}</span>
            {viewName}
          </span>
          {state.plans[addDays(weekStart, -7)] && (
            <button
              className="btn ghost auto-fill-week"
              onClick={rebuildFromLastWeek}
              title="Replace this week with a fresh rota seeded from last week's shifts"
            >
              Rebuild from last week
            </button>
          )}
          <button
            className="btn primary auto-fill-week"
            onClick={autoFillWeek}
            title="Populate every open shift for this week from availability and coverage"
          >
            Auto-fill whole week
          </button>
          <button
            className="btn ghost auto-fill-week"
            onClick={fillGapsOnly}
            title="Only fill open gaps, leaving every existing shift untouched"
          >
            Fill gaps only
          </button>
          {ROLES.map((role) => (
            <button
              key={role.id}
              className="btn ghost auto-fill-week"
              onClick={() => {
                if (
                  window.confirm(
                    `Auto-fill ${role.name} for the whole week? Other roles and hand-made shifts stay in place.`,
                  )
                ) {
                  actions.autoFillGroup(weekStart, [role.id]);
                }
              }}
              title={`Auto-assign only ${role.name} shifts`}
            >
              Auto-fill {role.name}
            </button>
          ))}
          <select
            className="highlight-select no-print"
            value={highlightEmployeeId}
            onChange={(e) => setHighlightEmployeeId(e.target.value)}
            aria-label="Highlight a person's shifts"
          >
            <option value="">Highlight person…</option>
            {state.employees.map((emp) => (
              <option key={emp.id} value={emp.id}>
                {emp.name}
              </option>
            ))}
          </select>
          <div className="segmented" role="group" aria-label="Schedule view">
            <button
              className={layout === 'grid' ? 'on' : ''}
              aria-pressed={layout === 'grid'}
              onClick={() => changeLayout('grid')}
            >
              {t(lang, 'rotaGrid')}
            </button>
            <button
              className={layout === 'list' ? 'on' : ''}
              aria-pressed={layout === 'list'}
              onClick={() => changeLayout('list')}
            >
              {t(lang, 'assignmentList')}
            </button>
          </div>
          {layout === 'list' && (
            <div className="segmented" role="group" aria-label="Group assignments by">
              <button
                className={listGroup === 'location' ? 'on' : ''}
                aria-pressed={listGroup === 'location'}
                onClick={() => setListGroup('location')}
              >
                {t(lang, 'groupByHotel')}
              </button>
              <button
                className={listGroup === 'type' ? 'on' : ''}
                aria-pressed={listGroup === 'type'}
                onClick={() => setListGroup('type')}
              >
                {t(lang, 'groupByType')}
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="planner-row no-print">
        <LaborSaverPanel state={state} weekStart={weekStart} plan={plan} actions={actions} />
        <HousekeepingPanel weekStart={weekStart} />
      </div>

      {helpOpen && (
        <div className="guide no-print">
          <div className="guide-steps">
            <div className="guide-step">
              <span className="guide-num">1</span>
              <span>
                Pick a hotel tab at the bottom, or stay on <strong>All locations</strong>.
              </span>
            </div>
            <div className="guide-step">
              <span className="guide-num">2</span>
              <span>
                Red cells need cover — click <strong>Assign</strong>, or run <strong>Auto-fill</strong>.
              </span>
            </div>
            <div className="guide-step">
              <span className="guide-num">3</span>
              <span>
                Check the hours, then <strong>Approve &amp; publish</strong> and <strong>Print</strong>.
              </span>
            </div>
          </div>
          <button className="btn tiny ghost" onClick={dismissGuide}>
            Got it
          </button>
        </div>
      )}

      {gaps.length > 0 && (
        <div className="banner warn no-print">
          <strong>
            {gaps.length} {t(lang, 'shiftsStillNeedCover')}
          </strong>{' '}
          {t(lang, 'autoTried')}
        </div>
      )}
      {conflictIds.size > 0 && !conflictsIgnored && (
        <div className="banner warn overlap-banner no-print">
          <strong>
            {conflictIds.size} {t(lang, 'doubleBooked')}
          </strong>{' '}
          {t(lang, 'doubleBookedHelp')}
          <button
            className="btn tiny ghost"
            onClick={() => setHighlightConflictShifts((v) => !v)}
          >
            {highlightConflictShifts ? 'Hide shifts' : 'Show shifts'}
          </button>
          <button
            className="btn tiny ghost"
            onClick={() => {
              localStorage.setItem(`schedulemaster.ignoredConflicts.${weekStart}`, '1');
              setConflictsIgnored(true);
            }}
          >
            Ignore for this week
          </button>
        </div>
      )}
      {ruleIssues.length > 0 && (
        <div className="banner warn no-print">
          <strong>
            {ruleIssues.length}{' '}
            {ruleIssues.length === 1 ? t(lang, 'ruleConflict') : t(lang, 'ruleConflicts')}
          </strong>{' '}
          {ruleIssues[0].employeeName}: {ruleIssues[0].message}{' '}
          <button className="btn tiny ghost" onClick={onOpenRules}>
            {t(lang, 'reviewRules')}
          </button>
          <button
            className="btn tiny ghost"
            onClick={() => setHighlightRuleShifts((v) => !v)}
          >
            {highlightRuleShifts ? 'Hide shifts' : 'Show shifts'}
          </button>
        </div>
      )}
      {viewStatus !== 'published' && gaps.length === 0 && ruleIssues.length === 0 && (
        <div className="banner info no-print">
          {t(lang, 'everythingCovered')}
        </div>
      )}

      <div className="legend no-print">
        <span className="legend-title">{t(lang, 'roles')}</span>
        {ROLES.map((r) => (
          <span className="legend-item" key={r.id}>
            <i style={{ background: r.color }} />
            {roleNameLang(lang, r.id)}
          </span>
        ))}
        <span className="legend-sep" />
        <span className="legend-item">
          <i className="legend-gap" />
          {t(lang, 'needsCover')}
        </span>
        <span className="legend-item">
          <i className="legend-flag" />
          {t(lang, 'extendedOvertime')}
        </span>
        <span className="legend-sep" />
        <span className="legend-item">
          <i className="legend-conflict" />
          Conflict
        </span>
        <span className="legend-item">
          <i className="legend-ot" />
          Overtime
        </span>
        <span className="legend-item">
          <i className="legend-rule" />
          Rule issue
        </span>
      </div>

      {layout === 'list' ? (
        renderAssignmentList()
      ) : (
      <div className="sheet-wrap">
        <table className="sheet">
          <colgroup>
            <col style={{ width: '200px' }} />
            {dates.map((d) => (
              <col key={d} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th className="corner rowhead" scope="col">
                {t(lang, 'shift')}
              </th>
              {dates.map((date) => {
                const open = gaps.filter((g) => g.date === date).length;
                return (
                  <th key={date} className={`day-th ${date === today ? 'today' : ''}`} scope="col">
                    <span className="day-th-name">{weekdayShortLang(lang, date)}</span>
                    <span className="day-th-date">{monthDayLang(lang, date)}</span>
                    {open > 0 ? (
                      <span className="day-th-gap">
                        {open} {t(lang, 'open')}
                      </span>
                    ) : (
                      <span className="day-th-ok">{t(lang, 'covered')}</span>
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {filter === 'all'
              ? (() => {
                  const flatRows = visibleLocations.flatMap((loc) =>
                    mergeDisplayRows(templatesFor(loc.id)).map((row) => ({ loc, row })),
                  );
                  flatRows.sort((a, b) => {
                    const roleDiff =
                      scheduleRoleOrder(a.row.role) - scheduleRoleOrder(b.row.role);
                    if (roleDiff !== 0) return roleDiff;
                    const labelDiff = a.row.label.localeCompare(b.row.label);
                    if (labelDiff !== 0) return labelDiff;
                    return (
                      visibleLocations.indexOf(a.loc) - visibleLocations.indexOf(b.loc)
                    );
                  });
                  if (flatRows.length === 0) {
                    return (
                      <tr>
                        <td className="empty-cell" colSpan={dates.length + 1}>
                          {t(lang, 'noCoverage')}
                        </td>
                      </tr>
                    );
                  }
                  const groups = new Map<string, typeof flatRows>();
                  for (const item of flatRows) {
                    const role = item.row.role;
                    if (!groups.has(role)) groups.set(role, []);
                    groups.get(role)!.push(item);
                  }
                  return [...groups.entries()].map(([role, items]) => (
                    <Fragment key={role}>
                      <tr className="role-group-row">
                        <td colSpan={dates.length + 1} className="role-group-cell">
                          <button
                            type="button"
                            className="role-group-toggle"
                            onClick={() =>
                              setCollapsedRoles((prev) => {
                                const next = new Set(prev);
                                if (next.has(role)) next.delete(role);
                                else next.add(role);
                                return next;
                              })
                            }
                          >
                            {collapsedRoles.has(role) ? '▸' : '▾'}{' '}
                            {roleNameLang(lang, role as RoleId)}
                          </button>
                        </td>
                      </tr>
                      {!collapsedRoles.has(role) &&
                        items.map(({ loc, row }) => renderRow(row, loc.id))}
                    </Fragment>
                  ));
                })()
              : templatesFor(filter).length > 0
                ? (() => {
                    const rows = mergeDisplayRows(templatesFor(filter));
                    if (rows.length === 0) return null;
                    const groups = new Map<string, typeof rows>();
                    for (const row of rows) {
                      if (!groups.has(row.role)) groups.set(row.role, []);
                      groups.get(row.role)!.push(row);
                    }
                    return [...groups.entries()].map(([role, items]) => (
                      <Fragment key={role}>
                        <tr className="role-group-row">
                          <td colSpan={dates.length + 1} className="role-group-cell">
                            <button
                              type="button"
                              className="role-group-toggle"
                              onClick={() =>
                                setCollapsedRoles((prev) => {
                                  const next = new Set(prev);
                                  if (next.has(role)) next.delete(role);
                                  else next.add(role);
                                  return next;
                                })
                              }
                            >
                              {collapsedRoles.has(role) ? '▸' : '▾'}{' '}
                              {roleNameLang(lang, role as RoleId)}
                            </button>
                          </td>
                        </tr>
                        {!collapsedRoles.has(role) &&
                          items.map((row) => renderRow(row, filter))}
                      </Fragment>
                    ));
                  })()
                : (
                    <tr>
                      <td className="empty-cell" colSpan={dates.length + 1}>
                        {t(lang, 'noCoverage')}
                      </td>
                    </tr>
                  )}
          </tbody>
        </table>
      </div>
      )}

      <div className="sheet-bottom no-print">
        <div className="sheet-tabs" role="tablist" aria-label="Locations">
          <span className="sheet-tabs-label">{t(lang, 'hotels')}</span>
          <button
            className={`sheet-tab ${filter === 'all' ? 'active' : ''}`}
            onClick={() => setFilter('all')}
            role="tab"
            aria-selected={filter === 'all'}
          >
            {t(lang, 'allLocations')}
          </button>
          {locations.map((loc) => (
            <button
              key={loc.id}
              className={`sheet-tab ${filter === loc.id ? 'active' : ''}`}
              onClick={() => setFilter(loc.id)}
              role="tab"
              aria-selected={filter === loc.id}
            >
              <span className="loc-dot" style={{ background: loc.color }} />
              {loc.name}
            </button>
          ))}
        </div>
        <div className="sheet-status">
          <span>
            {viewStatus === 'published' ? t(lang, 'published') : t(lang, 'draft')}
          </span>
          <span>
            {state.employees.length} {t(lang, 'people')}
          </span>
          <span>
            {plan.assignments.length} {t(lang, 'shifts')}
          </span>
          <span className={gaps.length ? 'stat-warn' : 'stat-good'}>
            {gaps.length} {t(lang, 'open')}
          </span>
          <span>
            {decimalHours(totalScheduled)} {t(lang, 'scheduledHours')}
          </span>
        </div>
      </div>

      <section className="hours-section">
        <div className="section-head">
          <h3>{t(lang, 'hoursByPerson')}</h3>
          <span className="muted">{t(lang, 'hoursHelp')}</span>
        </div>
        <div className="table-scroll">
          <table className="hours-table">
            <thead>
              <tr>
                <th>{t(lang, 'teamMember')}</th>
                <th>{t(lang, 'roles')}</th>
                <th>{t(lang, 'worksAt')}</th>
                <th>{t(lang, 'days')}</th>
                <th>{t(lang, 'scheduled')}</th>
                <th>{t(lang, 'target')}</th>
                <th>{t(lang, 'max')}</th>
                <th>{t(lang, 'flags')}</th>
              </tr>
            </thead>
            <tbody>
              {(() => {
                const groups = new Map<string, typeof summary>();
                for (const row of summary) {
                  const key = row.roles[0] || 'none';
                  if (!groups.has(key)) groups.set(key, []);
                  groups.get(key)!.push(row);
                }
                return [...groups.entries()].map(([role, rows]) => (
                  <Fragment key={role}>
                    <tr className="role-group-row">
                      <td colSpan={8} className="role-group-cell">
                        <button
                          type="button"
                          className="role-group-toggle"
                          onClick={() =>
                            setCollapsedHours((prev) => {
                              const next = new Set(prev);
                              if (next.has(role)) next.delete(role);
                              else next.add(role);
                              return next;
                            })
                          }
                        >
                          {collapsedHours.has(role) ? '▸' : '▾'}{' '}
                          {role === 'none'
                            ? 'No role'
                            : roleNameLang(lang, role as RoleId)}
                        </button>
                      </td>
                    </tr>
                    {!collapsedHours.has(role) &&
                      rows.map((row) => {
                        const isOt = row.scheduledMin > row.maxMin;
                        const isConflict = conflictEmployeeIds.has(row.employeeId);
                        const rowClass = [
                          row.scheduledMin === 0 ? 'row-idle' : '',
                          isConflict ? 'row-conflict' : isOt ? 'row-ot' : '',
                        ]
                          .filter(Boolean)
                          .join(' ');
                        return (
                          <tr key={row.employeeId} className={rowClass}>
                            <td>{row.name}</td>
                            <td>
                              <span className="role-inline">
                                {row.roles.map((r) => roleNameLang(lang, r)).join(', ')}
                              </span>
                            </td>
                            <td>
                              <span className="role-inline">
                                {row.locationIds.map((id) => locName(id)).filter(Boolean).join(' · ') || '—'}
                              </span>
                            </td>
                            <td>{row.days}</td>
                            <td>
                              <strong>{hoursLabel(row.scheduledMin)}</strong>
                            </td>
                            <td>{hoursLabel(row.targetMin)}</td>
                            <td>{hoursLabel(row.maxMin)}</td>
                            <td>
                              {row.flagged > 0 ? (
                                <span className="tag tag-overtime">
                                  {row.flagged} {t(lang, 'toReview')}
                                </span>
                              ) : row.scheduledMin > row.maxMin ? (
                                <span className="tag tag-overtime">{t(lang, 'overMax')}</span>
                              ) : (
                                <span className="muted">—</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                  </Fragment>
                ));
              })()}
            </tbody>
          </table>
        </div>
      </section>

      <div className="print-footer">
        <span>{state.companyName}</span>
        <span>
          {viewName} · {t(lang, 'weekOf')} {formatWeekLang(lang, weekStart)}
        </span>
        <span>ScheduleMaster</span>
      </div>
    </div>
  );
}
