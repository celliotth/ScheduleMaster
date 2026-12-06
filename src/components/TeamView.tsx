import { useState } from 'react';
import type { AppState, DayAvailability, Employee, Language, RoleId, ShiftRating } from '../types';
import { ROLES, certificationsFor, roleColor } from '../types';
import { SHIFT_RATINGS, SHIFT_SLOTS, effectiveRatings, shiftSlot } from '../lib/shifts';
import type { ScheduleActions } from '../store';
import { WEEKDAYS, WEEKDAYS_SHORT, formatTime, toMin } from '../lib/time';
import { extraSummary } from '../lib/extra';
import ManagerAccounts from './ManagerAccounts';

interface Props {
  state: AppState;
  actions: ScheduleActions;
}

export default function TeamView({ state, actions }: Props) {
  const [collapsed, setCollapsed] = useState<Set<string>>(
    () => new Set(['managers', ...ROLES.map((role) => role.id), 'unassigned']),
  );
  function toggleSection(key: string) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }
  function update(emp: Employee, patch: Partial<Employee>) {
    actions.saveEmployee({ ...emp, ...patch });
  }

  function toggleRole(emp: Employee, role: RoleId) {
    const roles = emp.roles.includes(role)
      ? emp.roles.filter((r) => r !== role)
      : [...emp.roles, role];
    update(emp, { roles });
  }

  function homeOf(emp: Employee): string {
    if (emp.homeLocationId && emp.locationIds.includes(emp.homeLocationId)) {
      return emp.homeLocationId;
    }
    return emp.locationIds[0] || state.locations[0]?.id || '';
  }

  function setHome(emp: Employee, locationId: string) {
    update(emp, {
      homeLocationId: locationId,
      locationIds: emp.locationIds.includes(locationId)
        ? emp.locationIds
        : [locationId, ...emp.locationIds],
    });
  }

  function toggleOtherLocation(emp: Employee, locationId: string) {
    if (locationId === homeOf(emp)) return;
    const locationIds = emp.locationIds.includes(locationId)
      ? emp.locationIds.filter((id) => id !== locationId)
      : [...emp.locationIds, locationId];
    update(emp, { locationIds });
  }

  function updateDay(emp: Employee, index: number, patch: Partial<DayAvailability>) {
    const availability = emp.availability.map((d, i) => (i === index ? { ...d, ...patch } : d));
    update(emp, { availability });
  }

  const managers = state.employees.filter((emp) => emp.kind === 'manager');
  const staff = state.employees.filter((emp) => emp.kind !== 'manager');
  const totalTarget = staff.reduce((sum, e) => sum + e.targetHours, 0);
  const certifications = certificationsFor(state);

  // One card per person: their first matching type, in the order below.
  function primaryRole(emp: Employee): RoleId | null {
    return ROLES.find((role) => emp.roles.includes(role.id))?.id ?? null;
  }
  const groups = ROLES.map((role) => ({
    role,
    people: staff.filter((emp) => primaryRole(emp) === role.id),
  }));
  const unassigned = staff.filter((emp) => !primaryRole(emp));

  function renderPerson(emp: Employee) {
    const isManager = emp.kind === 'manager';
    const preferredTemplates = state.templates.filter(
      (template) =>
        emp.roles.includes(template.role) &&
        template.locationIds.some((locationId) => emp.locationIds.includes(locationId)),
    );
    const preferredValue =
      emp.preferredTemplateId &&
      preferredTemplates.some((template) => template.id === emp.preferredTemplateId)
        ? emp.preferredTemplateId
        : '';
    return (
      <article className={`person ${isManager ? 'person-manager' : ''}`} key={emp.id}>
        <div className="person-head">
          <input
            className="name-input"
            value={emp.name}
            aria-label={isManager ? 'Manager name' : 'Team member name'}
            onChange={(e) => update(emp, { name: e.target.value })}
          />
          {isManager && <span className="manager-badge">Manager</span>}
          <button
            className="btn tiny"
            onClick={() => actions.duplicateEmployee(emp.id)}
            title="Duplicate this person"
          >
            Duplicate
          </button>
          <button
            className="btn tiny danger-ghost"
            onClick={() => {
              if (window.confirm(`Remove ${emp.name} from the team?`)) {
                actions.deleteEmployee(emp.id);
              }
            }}
          >
            Remove
          </button>
        </div>

        <div className="locations-row home-row">
          <label className="field inline home-location">
            <span>Home hotel</span>
            <select value={homeOf(emp)} onChange={(e) => setHome(emp, e.target.value)}>
              {state.locations.map((loc) => (
                <option key={loc.id} value={loc.id}>
                  {loc.name}
                </option>
              ))}
            </select>
          </label>
          <span className="mini-label">Can also work at</span>
          {state.locations
            .filter((loc) => loc.id !== homeOf(emp))
            .map((loc) => {
              const on = emp.locationIds.includes(loc.id);
              return (
                <label
                  key={loc.id}
                  className={`loc-check ${on ? 'on' : ''}`}
                  style={on ? { borderColor: loc.color, color: loc.color } : undefined}
                >
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={() => toggleOtherLocation(emp, loc.id)}
                  />
                  {loc.name}
                </label>
              );
            })}
          {state.locations.length <= 1 && (
            <span className="muted small">Add another hotel to offer cross-cover.</span>
          )}
        </div>
        {emp.locationIds.length === 0 && (
          <p className="mini-warning">Not assigned to a hotel, so they won&apos;t be scheduled.</p>
        )}

        <div className="roles-row">
          {ROLES.map((role) => {
            const on = emp.roles.includes(role.id);
            return (
              <label
                key={role.id}
                className={`role-check ${on ? 'on' : ''}`}
                style={on ? { borderColor: role.color, color: role.color } : undefined}
              >
                <input type="checkbox" checked={on} onChange={() => toggleRole(emp, role.id)} />
                {role.name}
              </label>
            );
          })}
        </div>

        <div className="hours-row">
          {isManager && (
            <label className="field inline">
              <span>Manager level</span>
              <select
                value={emp.managerLevel || 'all'}
                onChange={(e) =>
                  update(emp, {
                    managerLevel: e.target.value as 'front-of-house' | 'back-of-house' | 'all',
                  })
                }
              >
                <option value="front-of-house">Front of house</option>
                <option value="back-of-house">Back of house</option>
                <option value="all">All</option>
              </select>
            </label>
          )}
          {!isManager && (
            <label className="field inline">
              <span>Target hrs / week</span>
              <input
                type="number"
                min={0}
                max={80}
                value={emp.targetHours}
                onChange={(e) => update(emp, { targetHours: Number(e.target.value) })}
              />
            </label>
          )}
          <label className="field inline">
            <span>Max hrs / week</span>
            <input
              type="number"
              min={0}
              max={90}
              value={emp.maxHours}
              onChange={(e) => update(emp, { maxHours: Number(e.target.value) })}
            />
          </label>
          <label className="field inline">
            <span>Drive / trip (min)</span>
            <input
              type="number"
              min={0}
              max={240}
              step={5}
              value={emp.driveMinutes ?? 0}
              onChange={(e) => update(emp, { driveMinutes: Number(e.target.value) })}
            />
          </label>
          <label className="field inline">
            <span>Term date</span>
            <input
              type="date"
              value={emp.terminationDate || ''}
              onChange={(e) =>
                update(emp, { terminationDate: e.target.value || undefined })
              }
            />
          </label>
          <label className="field inline">
            <span>Preferred shift</span>
            <select
              value={preferredValue}
              onChange={(e) => {
                const value = e.target.value;
                if (!value) {
                  update(emp, { preferredTemplateId: undefined, shiftPreference: 'any' });
                  return;
                }
                const template = preferredTemplates.find((item) => item.id === value);
                update(emp, {
                  preferredTemplateId: value,
                  shiftPreference: template ? shiftSlot(toMin(template.start)) : 'any',
                });
              }}
            >
              <option value="">No preference</option>
              {preferredTemplates.map((template) => (
                <option key={template.id} value={template.id}>
                  {template.label} · {formatTime(template.start)}–{formatTime(template.end)}
                </option>
              ))}
            </select>
          </label>
          <label className="field inline">
            <span>Employment</span>
            <select
              value={emp.employmentType === 'part-time' ? 'part-time' : 'full-time'}
              onChange={(e) => {
                const partTime = e.target.value === 'part-time';
                update(emp, {
                  employmentType: partTime ? 'part-time' : 'full-time',
                  fullTime: !partTime,
                  partTime,
                  employment: partTime ? 'part-time' : 'full-time',
                });
              }}
            >
              <option value="full-time">Full-time</option>
              <option value="part-time">Part-time</option>
            </select>
          </label>
          <label className="field inline">
            <span>Rota language</span>
            <select
              value={emp.language || 'en'}
              onChange={(e) =>
                update(emp, {
                  language: (e.target.value === 'es' ? 'es' : 'en') as Language,
                })
              }
            >
              <option value="en">English</option>
              <option value="es">Español</option>
            </select>
          </label>
        </div>

        <div className="shift-ratings">
          <span className="mini-label">Shift strength</span>
          <div className="rating-row">
            {SHIFT_SLOTS.map((slot) => {
              const ratings = effectiveRatings(emp);
              return (
                <label className="rating-field" key={slot.id}>
                  <span>{slot.label}</span>
                  <select
                    value={ratings[slot.id]}
                    aria-label={`${emp.name} ${slot.label} rating`}
                    className={`rating-select rating-${ratings[slot.id]}`}
                    onChange={(e) =>
                      update(emp, {
                        shiftRatings: {
                          ...ratings,
                          [slot.id]: Number(e.target.value) as ShiftRating,
                        },
                      })
                    }
                  >
                    {SHIFT_RATINGS.map((rating) => (
                      <option key={rating.value} value={rating.value}>
                        {rating.label}
                      </option>
                    ))}
                  </select>
                </label>
              );
            })}
          </div>
        </div>

        <div className="cert-row">
          <span className="mini-label">Certifications</span>
          {certifications.length === 0 && (
            <span className="muted small">
              None set up yet — add them in Locations &amp; coverage.
            </span>
          )}
          {certifications.map((cert) => {
            const held = (emp.certifications || []).includes(cert.id);
            return (
              <label key={cert.id} className={`cert-check ${held ? 'on' : ''}`}>
                <input
                  type="checkbox"
                  checked={held}
                  onChange={() => {
                    const current = emp.certifications || [];
                    const certifications = held
                      ? current.filter((id) => id !== cert.id)
                      : [...current, cert.id];
                    update(emp, { certifications });
                  }}
                />
                {cert.name}
              </label>
            );
          })}
        </div>

        {isManager ? (
          <div className="availability">
            <div className="availability-head">
              <span>Can cover these days</span>
              <span className="muted small">on / off</span>
            </div>
            <div className="template-days manager-days">
              {WEEKDAYS_SHORT.map((day, index) => {
                const on = Boolean(emp.availability[index]?.available);
                return (
                  <button
                    key={day}
                    type="button"
                    className={`day-pill ${on ? 'on' : ''}`}
                    aria-pressed={on}
                    onClick={() => updateDay(emp, index, { available: !on })}
                  >
                    {day}
                  </button>
                );
              })}
            </div>
            <p className="muted small manager-note">
              Auto-fill only calls on managers after staff, overtime and extended shifts are used up.
              Mark a day off to keep them out of that week entirely.
            </p>
          </div>
        ) : (
          <div className="availability">
            <div className="availability-head">
              <span>Normal availability</span>
              <span className="muted small">off by default</span>
            </div>
            {WEEKDAYS.map((day, index) => {
              const a = emp.availability[index];
              return (
                <div className={`avail-day ${a.available ? 'on' : ''}`} key={day}>
                  <label className="avail-toggle">
                    <input
                      type="checkbox"
                      checked={a.available}
                      onChange={(e) =>
                        updateDay(emp, index, {
                          available: e.target.checked,
                          ...(e.target.checked && a.start === '09:00' && a.end === '17:00'
                            ? { start: '00:00', end: '23:59' }
                            : {}),
                        })
                      }
                    />
                    <span>{WEEKDAYS_SHORT[index]}</span>
                  </label>
                  {a.available ? (
                    <div className="avail-times">
                      <input
                        type="time"
                        value={a.start}
                        aria-label={`${day} start`}
                        onChange={(e) => updateDay(emp, index, { start: e.target.value })}
                      />
                      <span>–</span>
                      <input
                        type="time"
                        value={a.end}
                        aria-label={`${day} end`}
                        onChange={(e) => updateDay(emp, index, { end: e.target.value })}
                      />
                    </div>
                  ) : (
                    <span className="muted avail-off">Off</span>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {!isManager && emp.extra.length > 0 && (
          <div className="person-extra">
            <span className="mini-label">Extra availability</span>
            {emp.extra.map((block) => (
              <span className="muted small" key={block.id}>
                {extraSummary(block)}
              </span>
            ))}
          </div>
        )}

        <div className="person-roles-dots">
          {emp.roles.map((r) => (
            <span key={r} className="role-dot" style={{ background: roleColor(r) }} />
          ))}
        </div>
      </article>
    );
  }

  return (
    <div className="team-view">
      <div className="section-head">
        <div>
          <h2>Team &amp; availability</h2>
          <p className="muted">
            Set the hours each person wants, which hotels they cover, and their normal week. Leave
            overrides availability for approved weeks.
          </p>
        </div>
        <div className="section-meta">
          <span>
            <strong>{staff.length}</strong> people
          </span>
          <span>
            <strong>{managers.length}</strong> manager{managers.length === 1 ? '' : 's'}
          </span>
          <span>
            <strong>{totalTarget}</strong> target hours / week
          </span>
        </div>
      </div>

      <section className="people-section">
        <div className="availability-head">
          <button
            type="button"
            className="role-group-toggle"
            onClick={() => toggleSection('managers')}
          >
            {collapsed.has('managers') ? '▸' : '▾'} Manager
          </button>
          <span className="muted small">
            Day-by-day cover, used only when the team is already at its limit.
          </span>
          <button className="btn tiny group-add" onClick={() => actions.addEmployee('manager')}>
            + Add manager
          </button>
        </div>
        {!collapsed.has('managers') &&
          (managers.length === 0 ? (
            <p className="muted small">
              No managers on the rota yet. Add one to keep them available as last-resort cover.
            </p>
          ) : (
            <div className="people-grid">{managers.map(renderPerson)}</div>
          ))}
      </section>

      {groups.map(({ role, people }) => (
        <section className="people-section" key={role.id}>
          <div className="availability-head">
            <button
              type="button"
              className="role-group-toggle"
              onClick={() => toggleSection(role.id)}
            >
              {collapsed.has(role.id) ? '▸' : '▾'}{' '}
              <span className="role-dot" style={{ background: role.color }} />
              {role.name}
            </button>
            <span className="muted small">
              {people.length} {people.length === 1 ? 'person' : 'people'}
            </span>
            <button
              className="btn tiny group-add"
              onClick={() => actions.addEmployee('staff', role.id)}
            >
              + Add {role.name}
            </button>
          </div>
          {!collapsed.has(role.id) &&
            (people.length === 0 ? (
              <p className="muted small">
                No {role.name.toLowerCase()} team members yet. Add one, or tick this type on someone
                above.
              </p>
            ) : (
              <div className="people-grid">{people.map(renderPerson)}</div>
            ))}
        </section>
      ))}

      {unassigned.length > 0 && (
        <section className="people-section">
          <div className="availability-head">
            <button
              type="button"
              className="role-group-toggle"
              onClick={() => toggleSection('unassigned')}
            >
              {collapsed.has('unassigned') ? '▸' : '▾'} No team type yet
            </button>
            <span className="muted small">
              Tick a type above so Auto-fill knows what these people can cover.
            </span>
          </div>
          {!collapsed.has('unassigned') && (
            <div className="people-grid">{unassigned.map(renderPerson)}</div>
          )}
        </section>
      )}

      <ManagerAccounts />
    </div>
  );
}
