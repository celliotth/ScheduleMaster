import { useEffect, useState } from 'react';
import type { AppState, Plan } from '../types';
import type { ScheduleActions } from '../store';
import {
  WEEKDAYS_SHORT,
  formatMonthDay,
  formatTime,
  hoursLabel,
  toMin,
  weekDates,
  weekdayOf,
} from '../lib/time';
import { distributeLaborCut, type TrimSide } from '../lib/labor';
import '../labor.css';

interface Props {
  state: AppState;
  weekStart: string;
  plan: Plan;
  actions: ScheduleActions;
}


export default function LaborSaverPanel({ state, weekStart, plan, actions }: Props) {
  const [open, setOpen] = useState(false);
  const [day, setDay] = useState(weekStart);
  const [hours, setHours] = useState(2);
  const [selected, setSelected] = useState<Record<string, TrimSide>>({});
  const [notice, setNotice] = useState('');

  useEffect(() => {
    setDay(weekStart);
    setSelected({});
    setNotice('');
  }, [weekStart]);

  const rows = state.templates
    .filter((template) => template.weekdays.includes(weekdayOf(day)))
    .filter((template) => toMin(template.end) > toMin(template.start))
    .sort((a, b) => toMin(a.start) - toMin(b.start))
    .map((template) => {
      const override = plan.overrides?.[day]?.[template.id];
      return {
        template,
        start: override?.start ?? template.start,
        end: override?.end ?? template.end,
        trimmed: Boolean(override),
      };
    });

  const appliedCount = Object.keys(plan.overrides?.[day] ?? {}).length;
  const totalMinutes = Number.isFinite(hours) ? Math.max(0, Math.round(hours * 60)) : 0;
  const previewList = distributeLaborCut(
    rows.map((row) => ({
      templateId: row.template.id,
      start: row.start,
      end: row.end,
    })),
    totalMinutes,
    selected,
  );
  const previews = Object.fromEntries(previewList.map((preview) => [preview.templateId, preview]));

  const canApply = previewList.length > 0;

  function toggle(templateId: string, on: boolean) {
    setSelected((previous) => {
      const next = { ...previous };
      if (on) next[templateId] = 'end';
      else delete next[templateId];
      return next;
    });
    setNotice('');
  }

  function apply() {
    if (!canApply) return;
    const windows = previewList.map((preview) => ({
      templateId: preview.templateId,
      start: preview.start,
      end: preview.end,
    }));
    actions.applyLaborSaver(weekStart, day, windows);
    setNotice(
      `${windows.length} shift${windows.length === 1 ? '' : 's'} trimmed on ${formatMonthDay(day)}. Auto-fill keeps these hours.`,
    );
  }

  function clear() {
    actions.clearLaborSaver(weekStart, day);
    setSelected({});
    setNotice('Labor saver removed — the day is back to its normal shifts.');
  }

  return (
    <section className={`panel labor-panel no-print ${open ? 'open' : ''}`}>
      <div className="labor-head">
        <div>
          <h3>
            Labor saver
            {appliedCount > 0 && (
              <span className="labor-badge">
                {appliedCount} shift{appliedCount === 1 ? '' : 's'} trimmed
              </span>
            )}
          </h3>
          {open && (
            <p className="muted small">
              Cut hours from one day without changing the coverage template. Pick the hours, then the
              shifts that give them up — from the start or the end.
            </p>
          )}
        </div>
        <button className="btn tiny ghost" type="button" onClick={() => setOpen((value) => !value)}>
          {open ? 'Close' : 'Open'}
        </button>
      </div>

      {open && (
        <div className="labor-body">
          <div className="labor-days" role="tablist" aria-label="Labor saver day">
            {weekDates(weekStart).map((date) => {
              const count = Object.keys(plan.overrides?.[date] ?? {}).length;
              return (
                <button
                  key={date}
                  type="button"
                  role="tab"
                  aria-selected={date === day}
                  className={`labor-day ${date === day ? 'active' : ''}`}
                  onClick={() => {
                    setDay(date);
                    setSelected({});
                    setNotice('');
                  }}
                >
                  <span>{WEEKDAYS_SHORT[weekdayOf(date)]}</span>
                  <em>{formatMonthDay(date)}</em>
                  {count > 0 && (
                    <i
                      className="labor-day-dot"
                      title={`${count} trimmed shift${count === 1 ? '' : 's'}`}
                    />
                  )}
                </button>
              );
            })}
          </div>

          <div className="labor-controls">
            <label className="field inline">
              <span>Hours to cut</span>
              <input
                type="number"
                min={0.5}
                max={24}
                step={0.5}
                value={hours}
                onChange={(event) => setHours(Number(event.target.value))}
              />
            </label>
            <p className="muted small">
              Shared evenly across the shifts you tick. Each shift keeps at least one hour.
            </p>
          </div>

          {rows.length === 0 ? (
            <p className="muted small">No shifts are set up for this day.</p>
          ) : (
            <div className="labor-shifts">
              {rows.map((row) => {
                const id = row.template.id;
                const side = selected[id];
                const preview = previews[id];
                return (
                  <div className={`labor-shift ${side ? 'on' : ''}`} key={id}>
                    <label className="labor-check">
                      <input
                        type="checkbox"
                        checked={Boolean(side)}
                        onChange={(event) => toggle(id, event.target.checked)}
                      />
                      <span className="labor-name">{row.template.label}</span>
                      {row.trimmed && <span className="labor-chip">Trimmed</span>}
                    </label>
                    <span className="labor-window">
                      {formatTime(row.start)}–{formatTime(row.end)}
                    </span>
                    {side && (
                      <select
                        className="labor-side"
                        value={side}
                        aria-label={`Trim ${row.template.label} from`}
                        onChange={(event) =>
                          setSelected((previous) => ({
                            ...previous,
                            [id]: event.target.value === 'start' ? 'start' : 'end',
                          }))
                        }
                      >
                        <option value="end">Trim end</option>
                        <option value="start">Trim start</option>
                      </select>
                    )}
                    {side &&
                      (preview ? (
                        <span className="labor-new">
                          {formatTime(preview.start)}–{formatTime(preview.end)}{' '}
                          <em>−{hoursLabel(preview.cut)}</em>
                        </span>
                      ) : (
                        <span className="labor-new labor-new-empty">too short to trim</span>
                      ))}
                  </div>
                );
              })}
            </div>
          )}

          <div className="labor-actions">
            <button className="btn primary" type="button" disabled={!canApply} onClick={apply}>
              Apply to {formatMonthDay(day)}
            </button>
            {appliedCount > 0 && (
              <button className="btn tiny ghost" type="button" onClick={clear}>
                Undo on this day
              </button>
            )}
            {notice && <span className="labor-notice">{notice}</span>}
          </div>
        </div>
      )}
    </section>
  );
}
