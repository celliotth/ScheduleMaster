import { useEffect, useState } from 'react';
import {
  WEEKDAYS_SHORT,
  formatMonthDay,
  weekDates,
  weekdayOf,
} from '../lib/time';

interface Settings {
  housekeepers: number;
  rooms: number;
  roomsPerPerson: number;
}

interface DayInput {
  arrivals: number;
  departures: number;
}

const STORAGE_KEY = 'schedulemaster.housekeeping';

function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        housekeepers: Number(parsed?.settings?.housekeepers ?? 4),
        rooms: Number(parsed?.settings?.rooms ?? 60),
        roomsPerPerson: Number(parsed?.settings?.roomsPerPerson ?? 12),
      };
    }
  } catch {
    // Ignore corrupt storage.
  }
  return { housekeepers: 4, rooms: 60, roomsPerPerson: 12 };
}

function loadDays(): Record<string, DayInput> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.days && typeof parsed.days === 'object') return parsed.days;
    }
  } catch {
    // Ignore corrupt storage.
  }
  return {};
}

function save(settings: Settings, days: Record<string, DayInput>) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ settings, days }));
  } catch {
    // Storage may be blocked; the planner still works for this session.
  }
}

export default function HousekeepingPanel({ weekStart }: { weekStart: string }) {
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState<Settings>(loadSettings);
  const [days, setDays] = useState<Record<string, DayInput>>(loadDays);
  const [day, setDay] = useState(weekStart);

  useEffect(() => {
    setDay(weekStart);
  }, [weekStart]);

  useEffect(() => {
    save(settings, days);
  }, [settings, days]);

  const dates = weekDates(weekStart);
  const input: DayInput = days[day] ?? { arrivals: 0, departures: 0 };
  const arrivals = Number.isFinite(input.arrivals) ? Math.max(0, Math.round(input.arrivals)) : 0;
  const departures = Number.isFinite(input.departures) ? Math.max(0, Math.round(input.departures)) : 0;

  const turnover = arrivals + departures;
  const roomsPerPerson = settings.roomsPerPerson > 0 ? settings.roomsPerPerson : 1;
  const needed = turnover > 0 ? Math.ceil(turnover / roomsPerPerson) : 0;
  const capped = Math.min(needed, settings.housekeepers);
  const shortfall = Math.max(0, needed - settings.housekeepers);
  const perPerson = capped > 0 ? Math.ceil(turnover / capped) : 0;

  function updateDay(patch: Partial<DayInput>) {
    setDays((previous) => ({
      ...previous,
      [day]: { ...input, ...patch },
    }));
  }

  return (
    <section className={`panel labor-panel no-print ${open ? 'open' : ''}`}>
      <div className="labor-head">
        <div>
          <h3>Housekeeping planner</h3>
          {open && (
            <p className="muted small">
              Set your staffing and room targets, then enter arrivals and departures for a day to get a
              scheduling recommendation.
            </p>
          )}
        </div>
        <button className="btn tiny ghost" type="button" onClick={() => setOpen((v) => !v)}>
          {open ? 'Close' : 'Open'}
        </button>
      </div>

      {open && (
        <div className="labor-body">
          <div className="labor-controls" style={{ flexWrap: 'wrap' }}>
            <label className="field inline">
              <span>Housekeepers on staff</span>
              <input
                type="number"
                min={0}
                max={50}
                value={settings.housekeepers}
                onChange={(e) =>
                  setSettings((s) => ({ ...s, housekeepers: Number(e.target.value) }))
                }
              />
            </label>
            <label className="field inline">
              <span>Total rooms</span>
              <input
                type="number"
                min={0}
                max={500}
                value={settings.rooms}
                onChange={(e) => setSettings((s) => ({ ...s, rooms: Number(e.target.value) }))}
              />
            </label>
            <label className="field inline">
              <span>Rooms per person (target)</span>
              <input
                type="number"
                min={1}
                max={50}
                value={settings.roomsPerPerson}
                onChange={(e) =>
                  setSettings((s) => ({ ...s, roomsPerPerson: Number(e.target.value) }))
                }
              />
            </label>
          </div>

          <div className="labor-days" role="tablist" aria-label="Housekeeping day">
            {dates.map((date) => {
              const d = days[date];
              const has = d && (d.arrivals > 0 || d.departures > 0);
              return (
                <button
                  key={date}
                  type="button"
                  role="tab"
                  aria-selected={date === day}
                  className={`labor-day ${date === day ? 'active' : ''}`}
                  onClick={() => setDay(date)}
                >
                  <span>{WEEKDAYS_SHORT[weekdayOf(date)]}</span>
                  <em>{formatMonthDay(date)}</em>
                  {has && <i className="labor-day-dot" title="Has arrivals/departures" />}
                </button>
              );
            })}
          </div>

          <div className="labor-controls" style={{ flexWrap: 'wrap' }}>
            <label className="field inline">
              <span>Arrivals</span>
              <input
                type="number"
                min={0}
                max={settings.rooms}
                value={arrivals}
                onChange={(e) => updateDay({ arrivals: Number(e.target.value) })}
              />
            </label>
            <label className="field inline">
              <span>Departures</span>
              <input
                type="number"
                min={0}
                max={settings.rooms}
                value={departures}
                onChange={(e) => updateDay({ departures: Number(e.target.value) })}
              />
            </label>
          </div>

          <div className="labor-shifts">
            <div className="labor-shift on">
              <span className="labor-name">Turnover rooms (arrivals + departures)</span>
              <span className="labor-window">{turnover}</span>
            </div>
            <div className="labor-shift on">
              <span className="labor-name">Housekeepers needed</span>
              <span className="labor-window">{needed || '—'}</span>
            </div>
            <div className="labor-shift on">
              <span className="labor-name">Available housekeepers</span>
              <span className="labor-window">{settings.housekeepers}</span>
            </div>
            <div className="labor-shift on">
              <span className="labor-name">Rooms per housekeeper (if all used)</span>
              <span className="labor-window">{perPerson || '—'}</span>
            </div>
          </div>

          {shortfall > 0 && (
            <p className="muted small" style={{ color: '#a8572f' }}>
              Short {shortfall} housekeeper{shortfall === 1 ? '' : 's'} for this day — consider
              bringing in cover or trimming stayover service.
            </p>
          )}
          {needed === 0 && (
            <p className="muted small">No turnover entered for this day.</p>
          )}
          {needed > 0 && shortfall === 0 && (
            <p className="muted small">
              Schedule {capped} housekeeper{capped === 1 ? '' : 's'}; aim for about {perPerson} rooms
              each.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
