import { useEffect, useState } from 'react';
import type { AppState, Plan, SchedulingRules } from '../types';
import type { ScheduleActions } from '../store';
import { normaliseRules, ruleIssues } from '../lib/rules';
import { formatDay, formatWeek } from '../lib/time';
import '../rules.css';

interface Props {
  state: AppState;
  weekStart: string;
  plan: Plan;
  actions: ScheduleActions;
}

function Toggle({
  on,
  label,
  onChange,
}: {
  on: boolean;
  label: string;
  onChange: (value: boolean) => void;
}) {
  return (
    <label className={`rule-switch ${on ? 'on' : 'off'}`}>
      <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} />
      <span className="rule-switch-track" aria-hidden="true">
        <span className="rule-switch-knob" />
      </span>
      <span className="rule-switch-label">{label}</span>
    </label>
  );
}

function NumberField({
  label,
  value,
  disabled,
  min,
  max,
  suffix,
  onCommit,
}: {
  label: string;
  value: number;
  disabled: boolean;
  min: number;
  max: number;
  suffix: string;
  onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState(String(value));

  useEffect(() => {
    setDraft(String(value));
  }, [value]);

  function commit() {
    const parsed = Number(draft);
    if (draft.trim() === '' || !Number.isFinite(parsed)) {
      setDraft(String(value));
      return;
    }
    onCommit(parsed);
  }

  return (
    <label className={`field inline rule-field ${disabled ? 'off' : ''}`}>
      <span>{label}</span>
      <span className="rule-number">
        <input
          type="number"
          min={min}
          max={max}
          step={0.5}
          value={draft}
          disabled={disabled}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          }}
        />
        <em>{suffix}</em>
      </span>
    </label>
  );
}

export default function RulesView({ state, weekStart, plan, actions }: Props) {
  const rules = normaliseRules(state.rules);
  const issues = ruleIssues(state, weekStart, plan.assignments, rules);
  const blocking = issues.filter((issue) => issue.severity === 'block').length;
  const preferences = issues.length - blocking;
  const onCount = [
    rules.noBackToBack,
    rules.noOverlap,
    rules.maxConsecutiveDays.enabled,
    rules.minRest.enabled,
    rules.splitShift.enabled,
    rules.shiftLength.enabled,
    rules.dailyMax.enabled,
  ].filter(Boolean).length;

  const save = (next: SchedulingRules) => actions.saveRules(next);
  const commit = (next: SchedulingRules) => actions.saveRules(normaliseRules(next));

  return (
    <div className="rules-view">
      <div className="section-head">
        <div>
          <h2>Scheduling rules</h2>
          <p className="muted">
            The rules below run inside Auto-fill and the weekly rule check. Switch one off and it
            stops applying straight away; switch it on and the next Auto-fill respects it.
          </p>
        </div>
        <span className="rules-count">{onCount} of 7 on</span>
      </div>

      <div className="rules-grid">
        <article className={`rule-card ${rules.noBackToBack ? 'on' : 'off'}`}>
          <header className="rule-head">
            <div>
              <h3>No back-to-back shifts</h3>
              <p className="muted small">
                Someone who finishes a late shift at 10pm or later is not put back on an early
                shift starting at 7am or earlier the next morning.
              </p>
            </div>
            <Toggle
              on={rules.noBackToBack}
              label={rules.noBackToBack ? 'On' : 'Off'}
              onChange={(value) => save({ ...rules, noBackToBack: value })}
            />
          </header>
        </article>

        <article className={`rule-card ${rules.noOverlap ? 'on' : 'off'}`}>
          <header className="rule-head">
            <div>
              <h3>No overlapping shifts</h3>
              <p className="muted small">
                The same person cannot be on two shifts at once. Overlaps are highlighted in yellow
                and the week cannot be published until one shift is removed or moved.
              </p>
            </div>
            <Toggle
              on={rules.noOverlap}
              label={rules.noOverlap ? 'On' : 'Off'}
              onChange={(value) => save({ ...rules, noOverlap: value })}
            />
          </header>
        </article>

        <article className={`rule-card ${rules.maxConsecutiveDays.enabled ? 'on' : 'off'}`}>
          <header className="rule-head">
            <div>
              <h3>Days in a row</h3>
              <p className="muted small">
                The most days one person should work without a day off. Auto-fill leaves them out
                once they reach the limit.
              </p>
            </div>
            <Toggle
              on={rules.maxConsecutiveDays.enabled}
              label={rules.maxConsecutiveDays.enabled ? 'On' : 'Off'}
              onChange={(value) =>
                save({
                  ...rules,
                  maxConsecutiveDays: { ...rules.maxConsecutiveDays, enabled: value },
                })
              }
            />
          </header>
          <div className="rule-controls">
            <NumberField
              label="Maximum run"
              value={rules.maxConsecutiveDays.days}
              disabled={!rules.maxConsecutiveDays.enabled}
              min={1}
              max={14}
              suffix="days"
              onCommit={(value) =>
                commit({
                  ...rules,
                  maxConsecutiveDays: { ...rules.maxConsecutiveDays, days: value },
                })
              }
            />
          </div>
        </article>

        <article className={`rule-card ${rules.minRest.enabled ? 'on' : 'off'}`}>
          <header className="rule-head">
            <div>
              <h3>Rest between shifts</h3>
              <p className="muted small">
                How long someone should be off between the end of one shift and the start of the
                next. 16 hours is a common hotel target.
              </p>
            </div>
            <Toggle
              on={rules.minRest.enabled}
              label={rules.minRest.enabled ? 'On' : 'Off'}
              onChange={(value) => save({ ...rules, minRest: { ...rules.minRest, enabled: value } })}
            />
          </header>
          <div className="rule-controls">
            <NumberField
              label="Rest target"
              value={rules.minRest.hours}
              disabled={!rules.minRest.enabled}
              min={4}
              max={24}
              suffix="hours"
              onCommit={(value) =>
                commit({ ...rules, minRest: { ...rules.minRest, hours: value } })
              }
            />
            <label className={`field inline rule-field ${rules.minRest.enabled ? '' : 'off'}`}>
              <span>If a shift breaks it</span>
              <select
                value={rules.minRest.strength}
                disabled={!rules.minRest.enabled}
                onChange={(e) =>
                  save({
                    ...rules,
                    minRest: {
                      ...rules.minRest,
                      strength: e.target.value === 'block' ? 'block' : 'prefer',
                    },
                  })
                }
              >
                <option value="prefer">Prefer — avoid it, but allow it</option>
                <option value="block">Block — Auto-fill will not do it</option>
              </select>
            </label>
          </div>
        </article>

        <article className={`rule-card ${rules.splitShift.enabled ? 'on' : 'off'}`}>
          <header className="rule-head">
            <div>
              <h3>Split shifts</h3>
              <p className="muted small">
                Two shifts in one day, such as breakfast and dinner. Switch off to keep everyone to
                one shift a day.
              </p>
            </div>
            <Toggle
              on={rules.splitShift.enabled}
              label={rules.splitShift.enabled ? 'Allowed' : 'Off'}
              onChange={(value) =>
                save({ ...rules, splitShift: { ...rules.splitShift, enabled: value } })
              }
            />
          </header>
          <div className="rule-controls">
            <NumberField
              label="Parts must be within"
              value={rules.splitShift.maxGapHours}
              disabled={!rules.splitShift.enabled}
              min={1}
              max={12}
              suffix="hours apart"
              onCommit={(value) =>
                commit({ ...rules, splitShift: { ...rules.splitShift, maxGapHours: value } })
              }
            />
          </div>
        </article>

        <article className={`rule-card ${rules.shiftLength.enabled ? 'on' : 'off'}`}>
          <header className="rule-head">
            <div>
              <h3>Shift length</h3>
              <p className="muted small">
                The shortest and longest single shift. Auto-fill never stretches a shift past the
                maximum.
              </p>
            </div>
            <Toggle
              on={rules.shiftLength.enabled}
              label={rules.shiftLength.enabled ? 'On' : 'Off'}
              onChange={(value) =>
                save({ ...rules, shiftLength: { ...rules.shiftLength, enabled: value } })
              }
            />
          </header>
          <div className="rule-controls">
            <NumberField
              label="Minimum"
              value={rules.shiftLength.minHours}
              disabled={!rules.shiftLength.enabled}
              min={1}
              max={12}
              suffix="hours"
              onCommit={(value) =>
                commit({ ...rules, shiftLength: { ...rules.shiftLength, minHours: value } })
              }
            />
            <NumberField
              label="Maximum"
              value={rules.shiftLength.maxHours}
              disabled={!rules.shiftLength.enabled}
              min={2}
              max={24}
              suffix="hours"
              onCommit={(value) =>
                commit({ ...rules, shiftLength: { ...rules.shiftLength, maxHours: value } })
              }
            />
          </div>
        </article>

        <article className={`rule-card ${rules.dailyMax.enabled ? 'on' : 'off'}`}>
          <header className="rule-head">
            <div>
              <h3>Hours in one day</h3>
              <p className="muted small">
                The most one person can work across all shifts in a calendar day — the cap on a
                double. 12 hours is a normal day; allow 16 for a double.
              </p>
            </div>
            <Toggle
              on={rules.dailyMax.enabled}
              label={rules.dailyMax.enabled ? 'On' : 'Off'}
              onChange={(value) =>
                save({ ...rules, dailyMax: { ...rules.dailyMax, enabled: value } })
              }
            />
          </header>
          <div className="rule-controls">
            <NumberField
              label="Daily maximum"
              value={rules.dailyMax.hours}
              disabled={!rules.dailyMax.enabled}
              min={4}
              max={24}
              suffix="hours"
              onCommit={(value) =>
                commit({ ...rules, dailyMax: { ...rules.dailyMax, hours: value } })
              }
            />
          </div>
        </article>
      </div>

      <section className="panel rules-check">
        <div className="section-head">
          <div>
            <h3>This week&apos;s rule check</h3>
            <p className="muted small">
              Checked against {formatWeek(weekStart)}. Changing a rule updates this list straight
              away.
            </p>
          </div>
          <span className={`rules-score ${issues.length ? 'warn' : 'ok'}`}>
            {issues.length === 0 ? 'Clear' : `${blocking} blocking · ${preferences} to watch`}
          </span>
        </div>

        {issues.length === 0 ? (
          <p className="rules-clear">
            No shift in this week breaks a rule that is switched on.
          </p>
        ) : (
          <ul className="rules-issues">
            {issues.map((issue) => (
              <li className="rules-issue" key={issue.id}>
                <span className={`rules-sev ${issue.severity}`}>
                  {issue.severity === 'block' ? 'Rule' : 'Preference'}
                </span>
                <div className="rules-issue-body">
                  <strong>{issue.employeeName}</strong>
                  <span className="muted small"> · {formatDay(issue.date)}</span>
                  <p>{issue.message}</p>
                </div>
              </li>
            ))}
          </ul>
        )}

        <p className="muted small rules-foot">
          Rules flag shifts but never change anyone&apos;s availability, weekly target or maximum
          hours — those live on the Team tab.
        </p>
      </section>
    </div>
  );
}
