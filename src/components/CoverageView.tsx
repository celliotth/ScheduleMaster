import { Fragment, useState } from 'react';
import type { AppState, RoleId, ShiftTemplate } from '../types';
import { ROLES, certificationsFor, roleColor, roleName, templateLocationIds } from '../types';
import type { ScheduleActions } from '../store';
import { LOCATION_PRESETS } from '../lib/presets';
import { WEEKDAYS_SHORT } from '../lib/time';

interface Props {
  state: AppState;
  actions: ScheduleActions;
}

/** Coverage order: Front Desk, Maintenance, Housekeeping, then Breakfast. */
const ROLE_ORDER: RoleId[] = ['front-desk', 'maintenance', 'laundry', 'breakfast'];
function roleOrder(role: RoleId): number {
  const index = ROLE_ORDER.indexOf(role);
  return index === -1 ? ROLE_ORDER.length : index;
}

export default function CoverageView({ state, actions }: Props) {
  const [name, setName] = useState('');
  const [preset, setPreset] = useState('small-bnb');
  const [certName, setCertName] = useState('');
  const certifications = certificationsFor(state);

  function update(template: ShiftTemplate, patch: Partial<ShiftTemplate>) {
    actions.saveTemplate({ ...template, ...patch });
  }

  function toggleRequire(template: ShiftTemplate, certId: string) {
    const requires = template.requires || [];
    update(template, {
      requires: requires.includes(certId)
        ? requires.filter((id) => id !== certId)
        : [...requires, certId],
    });
  }

  function toggleShiftLocation(template: ShiftTemplate, locationId: string) {
    const locationIds = templateLocationIds(template);
    update(template, {
      locationIds: locationIds.includes(locationId)
        ? locationIds.filter((id) => id !== locationId)
        : [...locationIds, locationId],
    });
  }

  function toggleDay(template: ShiftTemplate, day: number) {
    const weekdays = template.weekdays.includes(day)
      ? template.weekdays.filter((d) => d !== day)
      : [...template.weekdays, day].sort((a, b) => a - b);
    update(template, { weekdays });
  }

  function addLocation(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    actions.addLocation(name, preset);
    setName('');
    setPreset('small-bnb');
  }

  function addCertification(e: React.FormEvent) {
    e.preventDefault();
    if (!certName.trim()) return;
    actions.addCertification(certName);
    setCertName('');
  }

  function removeCertification(certId: string, certLabel: string) {
    const ok = window.confirm(
      `Remove the “${certLabel}” certification? It will be unticked on every shift and removed from the team.`,
    );
    if (ok) actions.removeCertification(certId);
  }

  function applyTemplate(locationId: string, locationName: string, presetId: string) {
    const chosen = LOCATION_PRESETS.find((p) => p.id === presetId);
    if (!chosen) return;
    const ok = window.confirm(
      `Replace ${locationName}'s current coverage with the “${chosen.name}” template? Existing shift assignments for that hotel are cleared and the weeks go back for review.`,
    );
    if (ok) actions.applyPreset(locationId, presetId);
  }

  return (
    <div className="coverage-view">
      <div className="section-head">
        <div>
          <h2>Hotel settings &amp; coverage</h2>
          <p className="muted">
            Hotels, their colours and signing-in codes come first, then the shift cover for each
            hotel. Change any shift, day, headcount or certification below.
          </p>
        </div>
      </div>

      <section className="panel hotels-first-panel">
        <div className="panel-head">
          <h3>Hotels</h3>
          <span className="muted small">
            Pick a colour per hotel — it appears on the rota, printout and staff view.
          </span>
        </div>
        <div className="location-list">
          {state.locations.map((loc) => {
            const shiftCount = state.templates.filter((t) =>
              templateLocationIds(t).includes(loc.id),
            ).length;
            const staffCount = state.employees.filter((e) => e.locationIds.includes(loc.id)).length;
            return (
              <div className="location-row" key={loc.id}>
                <input
                  className="loc-color"
                  type="color"
                  value={loc.color}
                  aria-label={`Colour for ${loc.name}`}
                  title={`Colour for ${loc.name}`}
                  onChange={(e) => actions.saveLocation({ ...loc, color: e.target.value })}
                />
                <input
                  className="loc-name"
                  value={loc.name}
                  aria-label="Hotel name"
                  onChange={(e) => actions.saveLocation({ ...loc, name: e.target.value })}
                />
                <span className="loc-meta">
                  {shiftCount} shifts · {staffCount} staff
                </span>
                <select
                  value=""
                  aria-label={`Load a template for ${loc.name}`}
                  onChange={(e) => {
                    if (e.target.value) {
                      applyTemplate(loc.id, loc.name, e.target.value);
                      e.target.value = '';
                    }
                  }}
                >
                  <option value="">Load template…</option>
                  {LOCATION_PRESETS.filter((p) => p.id !== 'custom').map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
                <button
                  className="btn tiny danger-ghost"
                  disabled={state.locations.length <= 1}
                  title={
                    state.locations.length <= 1
                      ? 'Keep at least one hotel'
                      : `Remove ${loc.name} and its coverage`
                  }
                  onClick={() => {
                    if (
                      window.confirm(
                        `Remove ${loc.name}, its coverage and its shift assignments? Staff stay on the team.`,
                      )
                    ) {
                      actions.deleteLocation(loc.id);
                    }
                  }}
                >
                  Remove
                </button>
              </div>
            );
          })}
        </div>

        <div className="week-start-setting">
          <label className="field inline">
            <span>Week starts on</span>
            <select
              value={state.locations[0]?.weekStartsOn ?? 0}
              onChange={(e) => {
                const value: 0 | 1 = e.target.value === '1' ? 1 : 0;
                actions.setWeekStartsOn(value);
              }}
            >
              <option value={0}>Sunday</option>
              <option value={1}>Monday</option>
            </select>
          </label>
          <span className="muted small">
            Sunday by default. This sets the rota week for every hotel in the group.
          </span>
        </div>

        <form className="add-location" onSubmit={addLocation}>
          <input
            type="text"
            placeholder="New hotel name"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <select value={preset} onChange={(e) => setPreset(e.target.value)} aria-label="Starting template">
            {LOCATION_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} — {p.description}
              </option>
            ))}
          </select>
          <button className="btn primary" type="submit">
            + Add hotel
          </button>
        </form>
      </section>

      <section className="panel cert-manage-panel">
        <div className="panel-head">
          <h3>Certifications</h3>
          <span className="muted small">
            Add the certificates you track, then tick the ones each shift below needs. Remove a
            certificate you no longer use and it is taken off every shift and team member.
          </span>
        </div>
        <div className="cert-list">
          {certifications.map((cert) => (
            <span className="cert-manage-chip" key={cert.id}>
              {cert.name}
              <button
                type="button"
                className="cert-remove"
                aria-label={`Remove ${cert.name}`}
                title={`Remove ${cert.name}`}
                onClick={() => removeCertification(cert.id, cert.name)}
              >
                ×
              </button>
            </span>
          ))}
          {certifications.length === 0 && (
            <span className="muted small">
              No certifications yet — add one to require it on a shift.
            </span>
          )}
        </div>
        <form className="add-cert" onSubmit={addCertification}>
          <input
            type="text"
            placeholder="New certification, e.g. Serving licence"
            aria-label="New certification name"
            value={certName}
            onChange={(e) => setCertName(e.target.value)}
          />
          <button className="btn" type="submit" disabled={!certName.trim()}>
            + Add certification
          </button>
        </form>
      </section>

      <section className="panel standard-shift-panel">
        <div className="panel-head">
          <div>
            <h3>Standard shifts</h3>
            <p className="muted small">
              Build each shift once — Front Desk AM, Front Desk PM, Breakfast — then tick the hotels
              where it runs. The same shift appears under every hotel that uses it, and editing it
              updates them all.
            </p>
          </div>
          <button
            className="btn tiny primary"
            onClick={() => actions.addTemplate(state.locations[0]?.id ?? '')}
            disabled={state.locations.length === 0}
          >
            + New standard shift
          </button>
        </div>
      </section>

      <section className="panel hotel-panel">
        <label className="field inline">
          <span>Company / group name</span>
          <input
            type="text"
            value={state.companyName}
            onChange={(e) => actions.setCompanyName(e.target.value)}
          />
        </label>
        <p className="muted small">
          Printed on every rota. Change coverage here, then run <strong>Auto-fill</strong> to apply it
          to a week.
        </p>
      </section>

      {state.locations.map((loc) => {
        const templates = state.templates
          .filter((t) => templateLocationIds(t).includes(loc.id))
          .sort(
            (a, b) => roleOrder(a.role) - roleOrder(b.role) || a.start.localeCompare(b.start),
          );
        return (
          <section className="panel coverage-group" key={loc.id}>
            <div className="coverage-group-head">
              <h3>
                <span className="loc-dot" style={{ background: loc.color }} />
                {loc.name}
              </h3>
              <span className="muted small">
                Standard shifts used here. Changes apply at every hotel that uses the same shift.
              </span>
              <button className="btn tiny" onClick={() => actions.addTemplate(loc.id)}>
                + Add standard shift here
              </button>
            </div>

            {templates.length === 0 && (
              <p className="muted small coverage-empty">
                No shifts yet. Add one, or load a template above.
              </p>
            )}

            <div className="template-list">
              {templates.map((template, index, sorted) => (
                <Fragment key={template.id}>
                  {(index === 0 || sorted[index - 1].role !== template.role) && (
                    <h4 className="coverage-role-head">
                      <span className="role-dot" style={{ background: roleColor(template.role) }} />
                      {roleName(template.role)}
                      <span className="muted small">
                        {templates.filter((t) => t.role === template.role).length} shifts
                      </span>
                    </h4>
                  )}
                  <div
                    className="template-card"
                    style={{ borderLeftColor: roleColor(template.role) }}
                  >
                  <div className="template-top">
                    <input
                      className="template-label"
                      value={template.label}
                      aria-label="Shift name"
                      onChange={(e) => update(template, { label: e.target.value })}
                    />
                    <button
                      className="btn tiny danger-ghost"
                      onClick={() => {
                        if (
                          window.confirm(
                            `Remove the “${template.label}” standard shift from every hotel and delete its scheduled shifts?`,
                          )
                        ) {
                          actions.deleteTemplate(template.id);
                        }
                      }}
                    >
                      Remove shift
                    </button>
                  </div>

                  <div className="template-row">
                    <label className="field inline">
                      <span>Role</span>
                      <select
                        value={template.role}
                        onChange={(e) => update(template, { role: e.target.value as ShiftTemplate['role'] })}
                      >
                        {ROLES.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="field inline">
                      <span>From</span>
                      <input
                        type="time"
                        value={template.start}
                        onChange={(e) => update(template, { start: e.target.value })}
                      />
                    </label>
                    <label className="field inline">
                      <span>To</span>
                      <input
                        type="time"
                        value={template.end}
                        onChange={(e) => update(template, { end: e.target.value })}
                      />
                    </label>
                    <label className="field inline">
                      <span>People</span>
                      <input
                        type="number"
                        min={1}
                        max={8}
                        value={template.headcount}
                        onChange={(e) => update(template, { headcount: Number(e.target.value) })}
                      />
                    </label>
                  </div>

                  <div className="shift-hotel-row">
                    <span className="mini-label">Used at</span>
                    {state.locations.map((hotel) => {
                      const on = templateLocationIds(template).includes(hotel.id);
                      return (
                        <label
                          key={hotel.id}
                          className={`loc-check ${on ? 'on' : ''}`}
                          style={on ? { borderColor: hotel.color, color: hotel.color } : undefined}
                        >
                          <input
                            type="checkbox"
                            checked={on}
                            onChange={() => toggleShiftLocation(template, hotel.id)}
                          />
                          {hotel.name}
                        </label>
                      );
                    })}
                    {templateLocationIds(template).length === 0 && (
                      <span className="muted small">
                        Not used at a hotel yet — tick one to add it to coverage.
                      </span>
                    )}
                  </div>

                  <div className="cert-row">
                    <span className="mini-label">Requires</span>
                    {certifications.length === 0 && (
                      <span className="muted small">No certifications set up yet — add one above.</span>
                    )}
                    {certifications.map((cert) => {
                      const on = (template.requires || []).includes(cert.id);
                      return (
                        <label key={cert.id} className={`cert-check ${on ? 'on' : ''}`}>
                          <input
                            type="checkbox"
                            checked={on}
                            onChange={() => toggleRequire(template, cert.id)}
                          />
                          {cert.name}
                        </label>
                      );
                    })}
                  </div>

                  <div className="template-days">
                    {WEEKDAYS_SHORT.map((day, index) => (
                      <button
                        key={day}
                        className={`day-pill ${template.weekdays.includes(index) ? 'on' : ''}`}
                        onClick={() => toggleDay(template, index)}
                        type="button"
                      >
                        {day}
                      </button>
                    ))}
                  </div>
                  </div>
                </Fragment>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
