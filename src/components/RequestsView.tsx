import { useMemo, useState } from 'react';
import type { AppState } from '../types';
import {
  WEEKDAYS_SHORT,
  addDays,
  datesBetween,
  formatShortRange,
  formatTime,
  toISODate,
  weekdayOf,
} from '../lib/time';
import { extraSummary } from '../lib/extra';
import type { ScheduleActions } from '../store';

interface Props {
  state: AppState;
  actions: ScheduleActions;
}

export default function RequestsView({ state, actions }: Props) {
  const today = toISODate(new Date());
  const [vacation, setVacation] = useState({
    employeeId: state.employees[0]?.id ?? '',
    start: today,
    end: today,
    note: '',
  });
  const [extra, setExtra] = useState({
    employeeId: state.employees[0]?.id ?? '',
    date: today,
    start: '06:00',
    end: '10:00',
    note: '',
    repeat: 'once' as 'once' | 'weekly',
    weekdays: [weekdayOf(today)],
    until: addDays(today, 28),
  });
  const [message, setMessage] = useState('');

  const requests = useMemo(
    () =>
      [...state.requests].sort((a, b) => {
        if (a.status !== b.status) {
          if (a.status === 'pending') return -1;
          if (b.status === 'pending') return 1;
        }
        return a.start < b.start ? 1 : -1;
      }),
    [state.requests],
  );

  const extraBlocks = useMemo(
    () =>
      state.employees
        .flatMap((emp) => emp.extra.map((block) => ({ emp, block })))
        .sort((a, b) => (a.block.date < b.block.date ? 1 : -1)),
    [state.employees],
  );

  const nameOf = (id: string) => state.employees.find((e) => e.id === id)?.name ?? 'Former staff';

  function submitVacation(e: React.FormEvent) {
    e.preventDefault();
    if (!vacation.employeeId || !vacation.start || !vacation.end || vacation.end < vacation.start) {
      setMessage('Pick a team member and a valid date range.');
      return;
    }
    actions.submitVacation(vacation);
    setVacation((v) => ({ ...v, note: '' }));
    setMessage('Vacation request submitted — it will wait for a manager decision.');
  }

  function submitExtra(e: React.FormEvent) {
    e.preventDefault();
    if (!extra.employeeId || !extra.date || extra.end <= extra.start) {
      setMessage('Choose a valid extra availability window.');
      return;
    }
    if (extra.repeat === 'weekly') {
      if (!extra.weekdays.length) {
        setMessage('Choose at least one day of the week.');
        return;
      }
      if (!extra.until || extra.until < extra.date) {
        setMessage('Choose a last day on or after the first date.');
        return;
      }
    }
    actions.addExtra(extra.employeeId, {
      date: extra.date,
      start: extra.start,
      end: extra.end,
      note: extra.note || undefined,
      ...(extra.repeat === 'weekly'
        ? { repeat: 'weekly' as const, weekdays: extra.weekdays, until: extra.until }
        : {}),
    });
    setExtra((x) => ({ ...x, note: '' }));
    setMessage('Extra availability added. The auto-scheduler will use it to cover gaps.');
  }

  return (
    <div className="requests-view">
      <div className="section-head">
        <div>
          <h2>Time off &amp; extra hours</h2>
          <p className="muted">
            Approving leave immediately rebuilds the affected week: the scheduler looks for cover,
            uses declared extra availability, and flags anything that needs a decision.
          </p>
        </div>
      </div>

      {message && <div className="banner info no-print">{message}</div>}

      <div className="split">
        <section className="panel">
          <h3>Vacation requests</h3>
          <div className="request-list">
            {requests.length === 0 && <p className="muted">No requests yet.</p>}
            {requests.map((r) => (
              <div className={`request-card ${r.status}`} key={r.id}>
                <div className="request-top">
                  <div>
                    <div className="request-name">{nameOf(r.employeeId)}</div>
                    <div className="request-dates">
                      {formatShortRange(r.start, r.end)} ·{' '}
                      {datesBetween(r.start, r.end).length} day
                      {datesBetween(r.start, r.end).length === 1 ? '' : 's'}
                    </div>
                  </div>
                  <span className={`status-tag ${r.status}`}>{r.status}</span>
                </div>
                {r.note && <p className="request-note">“{r.note}”</p>}
                {r.status === 'pending' ? (
                  <div className="request-actions">
                    <button
                      className="btn tiny primary"
                      onClick={() => {
                        actions.decideVacation(r.id, 'approved');
                        setMessage(
                          `Approved ${nameOf(r.employeeId)}'s leave. The affected schedule was rebuilt — check the Schedule tab for gaps.`,
                        );
                      }}
                    >
                      Approve
                    </button>
                    <button
                      className="btn tiny ghost"
                      onClick={() => actions.decideVacation(r.id, 'denied')}
                    >
                      Deny
                    </button>
                  </div>
                ) : (
                  <div className="request-foot">
                    {r.status === 'approved'
                      ? 'Leave approved — affected weeks now show as needing approval.'
                      : 'Request denied.'}
                  </div>
                )}
              </div>
            ))}
          </div>

          <form className="form-grid" onSubmit={submitVacation}>
            <h4 className="form-title">New vacation request</h4>
            <label className="field">
              <span>Team member</span>
              <select
                value={vacation.employeeId}
                onChange={(e) => setVacation((v) => ({ ...v, employeeId: e.target.value }))}
              >
                {state.employees.map((emp) => (
                  <option key={emp.id} value={emp.id}>
                    {emp.name}
                  </option>
                ))}
              </select>
            </label>
            <div className="field-row">
              <label className="field">
                <span>First day off</span>
                <input
                  type="date"
                  value={vacation.start}
                  onChange={(e) => setVacation((v) => ({ ...v, start: e.target.value }))}
                />
              </label>
              <label className="field">
                <span>Last day off</span>
                <input
                  type="date"
                  value={vacation.end}
                  min={vacation.start}
                  onChange={(e) => setVacation((v) => ({ ...v, end: e.target.value }))}
                />
              </label>
            </div>
            <label className="field">
              <span>Note (optional)</span>
              <input
                type="text"
                placeholder="e.g. family trip"
                value={vacation.note}
                onChange={(e) => setVacation((v) => ({ ...v, note: e.target.value }))}
              />
            </label>
            <button className="btn primary" type="submit">
              Submit request
            </button>
          </form>
        </section>

        <section className="panel">
          <h3>Extra availability</h3>
          <p className="muted small">
            “I can pick up this shift” — the scheduler treats these blocks as real availability when
            it is trying to cover leave.
          </p>
          <div className="extra-list">
            {extraBlocks.length === 0 && <p className="muted">Nobody has offered extra time yet.</p>}
            {extraBlocks.map(({ emp, block }) => (
              <div className="extra-card" key={block.id}>
                <div>
                  <div className="request-name">{emp.name}</div>
                  <div className="request-dates">{extraSummary(block)}</div>
                  {block.note && <p className="request-note">“{block.note}”</p>}
                </div>
                <button
                  className="assignee-remove"
                  title="Remove extra availability"
                  onClick={() => actions.removeExtra(emp.id, block.id)}
                >
                  ×
                </button>
              </div>
            ))}
          </div>

          <form className="form-grid" onSubmit={submitExtra}>
            <h4 className="form-title">Add extra availability</h4>
            <label className="field">
              <span>Team member</span>
              <select
                value={extra.employeeId}
                onChange={(e) => setExtra((x) => ({ ...x, employeeId: e.target.value }))}
              >
                {state.employees.map((emp) => (
                  <option key={emp.id} value={emp.id}>
                    {emp.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Repeats</span>
              <select
                value={extra.repeat}
                onChange={(e) =>
                  setExtra((x) => ({
                    ...x,
                    repeat: e.target.value === 'weekly' ? 'weekly' : 'once',
                  }))
                }
              >
                <option value="once">One time only</option>
                <option value="weekly">Every week</option>
              </select>
            </label>
            <label className="field">
              <span>{extra.repeat === 'weekly' ? 'First date' : 'Date'}</span>
              <input
                type="date"
                value={extra.date}
                onChange={(e) => {
                  const value = e.target.value;
                  setExtra((x) => ({
                    ...x,
                    date: value,
                    until: x.until < value ? value : x.until,
                  }));
                }}
              />
            </label>
            {extra.repeat === 'weekly' && (
              <>
                <div className="field">
                  <span>Days of the week</span>
                  <div className="template-days">
                    {WEEKDAYS_SHORT.map((day, index) => (
                      <button
                        key={day}
                        type="button"
                        className={`day-pill ${extra.weekdays.includes(index) ? 'on' : ''}`}
                        aria-pressed={extra.weekdays.includes(index)}
                        onClick={() =>
                          setExtra((x) => ({
                            ...x,
                            weekdays: x.weekdays.includes(index)
                              ? x.weekdays.filter((d) => d !== index)
                              : [...x.weekdays, index].sort((a, b) => a - b),
                          }))
                        }
                      >
                        {day}
                      </button>
                    ))}
                  </div>
                </div>
                <label className="field">
                  <span>Last day this repeats</span>
                  <input
                    type="date"
                    value={extra.until}
                    min={extra.date}
                    onChange={(e) => setExtra((x) => ({ ...x, until: e.target.value }))}
                  />
                </label>
              </>
            )}
            <div className="field-row">
              <label className="field">
                <span>From</span>
                <input
                  type="time"
                  value={extra.start}
                  onChange={(e) => setExtra((x) => ({ ...x, start: e.target.value }))}
                />
              </label>
              <label className="field">
                <span>To</span>
                <input
                  type="time"
                  value={extra.end}
                  onChange={(e) => setExtra((x) => ({ ...x, end: e.target.value }))}
                />
              </label>
            </div>
            <label className="field">
              <span>Note (optional)</span>
              <input
                type="text"
                placeholder="e.g. happy to do a split shift"
                value={extra.note}
                onChange={(e) => setExtra((x) => ({ ...x, note: e.target.value }))}
              />
            </label>
            <button className="btn primary" type="submit">
              Add availability
            </button>
          </form>
        </section>
      </div>
    </div>
  );
}
