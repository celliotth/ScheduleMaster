import { useEffect, useMemo, useState } from 'react';
import { useSchedule } from './store';
import { computeUncovered } from './lib/scheduler';
import { api, clearSessionToken } from './lib/api';
import { addDays, formatWeek, startOfWeek, toISODate } from './lib/time';
import ScheduleView from './components/ScheduleView';
import RequestsView from './components/RequestsView';
import TeamView from './components/TeamView';
import CoverageView from './components/CoverageView';
import RulesView from './components/RulesView';
import AccessView from './components/AccessView';
import TradesView from './components/TradesView';
import ActivityView from './components/ActivityView';
import { ruleIssues } from './lib/rules';
import { isHotelPublished, publishedHotels } from './lib/publish';
import { LANGUAGES, languageFrom } from './lib/i18n';
import type { Language } from './types';
import './shell.css';

type Tab = 'schedule' | 'requests' | 'team' | 'coverage' | 'rules' | 'trades' | 'access' | 'activity';

const TABS: { id: Tab; label: string }[] = [
  { id: 'schedule', label: 'Schedule' },
  { id: 'coverage', label: 'Hotel settings' },
  { id: 'team', label: 'Team' },
  { id: 'requests', label: 'Requests' },
  { id: 'rules', label: 'Rules' },
  { id: 'trades', label: 'Trades' },
  { id: 'access', label: 'Access' },
  { id: 'activity', label: 'Activity' },
];

export default function App() {
  const {
    state,
    actions,
    ensurePlan,
    ready,
    syncNotice,
    dismissSyncNotice,
    refresh,
  } = useSchedule();
  const weekStartsOn: 0 | 1 = state.locations[0]?.weekStartsOn === 1 ? 1 : 0;
  const [weekStart, setWeekStart] = useState(() =>
    startOfWeek(toISODate(new Date()), weekStartsOn),
  );
  const [tab, setTab] = useState<Tab>('schedule');
  const [unread, setUnread] = useState(0);
  const [language, setLanguage] = useState<Language>(() => {
    try {
      return languageFrom(localStorage.getItem('schedulemaster.language'));
    } catch {
      return 'en';
    }
  });

  function changeLanguage(next: Language) {
    setLanguage(next);
    try {
      localStorage.setItem('schedulemaster.language', next);
    } catch {
      // The rota still works; the choice just is not remembered.
    }
  }

  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    async function loadUnread() {
      try {
        const result = await api<{ unread: number }>('/api/notifications');
        if (!cancelled) setUnread(result.unread);
      } catch {
        // The badge is a convenience; the rota works without it.
      }
    }
    void loadUnread();
    const timer = window.setInterval(loadUnread, 60000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [ready]);

  useEffect(() => {
    if (ready) ensurePlan(weekStart);
  }, [ensurePlan, weekStart, ready]);

  // A hotel can move the rota week to Sunday or Monday. Re-anchor the visible week.
  useEffect(() => {
    setWeekStart((current) => startOfWeek(current, weekStartsOn));
  }, [weekStartsOn]);

  const plan = state.plans[weekStart];
  const gaps = useMemo(
    () => (plan ? computeUncovered(state, weekStart, plan.assignments, plan.overrides) : []),
    [plan, state, weekStart],
  );
  const pending = state.requests.filter((r) => r.status === 'pending').length;
  const thisWeek = startOfWeek(toISODate(new Date()), weekStartsOn);
  const ruleConflicts = useMemo(
    () => (plan ? ruleIssues(state, weekStart, plan.assignments) : []),
    [plan, state, weekStart],
  );

  /** Publish every hotel, or only the hotels listed. */
  function handlePublish(locationIds?: string[]) {
    if (!plan) return;
    const chosen = new Set(locationIds?.length ? locationIds : state.locations.map((l) => l.id));
    const locationOf = new Map(plan.assignments.map((a) => [a.id, a.locationId]));
    const conflictsHere = ruleConflicts.filter((issue) =>
      chosen.has(locationOf.get(issue.assignmentId) || ''),
    );
    const gapsHere = gaps.filter((gap) => chosen.has(gap.locationId));
    const doubleBooked = conflictsHere.filter((issue) => issue.rule === 'overlap');
    const ignored =
      localStorage.getItem(`schedulemaster.ignoredConflicts.${weekStart}`) === '1';
    if (doubleBooked.length && !ignored) {
      window.alert(
        `${doubleBooked.length} shift${doubleBooked.length === 1 ? ' is' : 's are'} double-booked. ` +
          'The overlapping shifts are highlighted in yellow on the schedule. Remove or move one, then publish.',
      );
      return;
    }
    const warnings: string[] = [];
    if (gapsHere.length) {
      warnings.push(
        `${gapsHere.length} shift${gapsHere.length === 1 ? '' : 's'} still need coverage.`,
      );
    }
    if (conflictsHere.length) {
      warnings.push(
        `${conflictsHere.length} shift${conflictsHere.length === 1 ? '' : 's'} break a scheduling rule.`,
      );
    }
    if (warnings.length) {
      const ok = window.confirm(`${warnings.join(' ')} Publish this schedule anyway?`);
      if (!ok) return;
    }
    actions.publish(weekStart, locationIds);
  }

  const sentHotels = plan ? publishedHotels(plan, state.locations).length : 0;

  function handlePrint() {
    if (tab !== 'schedule') {
      setTab('schedule');
      window.setTimeout(() => window.print(), 350);
    } else {
      window.print();
    }
  }

  async function handleSignOut() {
    try {
      await api('/api/auth/logout', { method: 'POST' });
    } catch {
      // Reload anyway so the gate checks the session again.
    }
    clearSessionToken('manager');
    window.location.reload();
  }

  if (!ready) {
    return (
      <div className="app-boot" role="status">
        <span className="app-boot-mark">SM</span>
        <span>Opening the manager desk…</span>
      </div>
    );
  }

  return (
    <div className="app">
      <header className="topbar no-print">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">
            SM
          </div>
          <div>
            <div className="brand-name">ScheduleMaster</div>
            <div className="brand-sub">
              {state.companyName} <span className="dot">·</span> {state.locations.length} hotel
              {state.locations.length === 1 ? '' : 's'} <span className="dot">·</span> weekly rota
            </div>
          </div>
        </div>

        <div className="weeknav">
          <button
            className="icon-btn"
            aria-label="Previous week"
            onClick={() => setWeekStart((w) => addDays(w, -7))}
          >
            ‹
          </button>
          <div className="weeknav-label">
            <span>{formatWeek(weekStart)}</span>
            {weekStart === thisWeek && <em>This week</em>}
          </div>
          <button
            className="icon-btn"
            aria-label="Next week"
            onClick={() => setWeekStart((w) => addDays(w, 7))}
          >
            ›
          </button>
          <button className="btn tiny ghost" onClick={() => setWeekStart(thisWeek)}>
            Today
          </button>
        </div>

        <div className="topactions">
          {plan && (
            <span className={`pill ${plan.status}`}>
              <span className="pill-dot" />
              {plan.status === 'published'
                ? 'Published'
                : sentHotels > 0
                  ? `Published ${sentHotels} of ${state.locations.length} hotels`
                  : 'Needs approval'}
            </span>
          )}
          <button
            className="btn"
            onClick={() => actions.regenerate(weekStart)}
            title="Rebuild this week from availability and coverage needs"
          >
            Auto-fill
          </button>
          {state.locations.length > 1 ? (
            // Several hotels: publish them all at once, or one at a time.
            <select
              className="btn primary publish-picker"
              value=""
              aria-label="Approve and publish"
              onChange={(event) => {
                const choice = event.target.value;
                if (!choice) return;
                handlePublish(choice === 'all' ? undefined : [choice]);
              }}
            >
              <option value="" disabled>
                Approve &amp; publish…
              </option>
              <option value="all">All hotels</option>
              {state.locations.map((location) => (
                <option key={location.id} value={location.id}>
                  {location.name}
                  {isHotelPublished(plan, location.id) ? ' (published)' : ''}
                </option>
              ))}
            </select>
          ) : (
            <button className="btn primary" onClick={() => handlePublish()}>
              Approve &amp; publish
            </button>
          )}
          <label className="lang-picker no-print">
            <span>Language</span>
            <select
              value={language}
              aria-label="Rota language"
              onChange={(e) => changeLanguage(e.target.value === 'es' ? 'es' : 'en')}
            >
              {LANGUAGES.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <button className="btn ghost" onClick={handlePrint}>
            Print
          </button>
          <button
            className="btn tiny ghost"
            onClick={() => void refresh()}
            title="Check for new staff requests and the latest saved rota"
          >
            Refresh
          </button>
          <button className="btn tiny ghost signout-btn" onClick={() => void handleSignOut()}>
            Sign out
          </button>
        </div>
      </header>

      <nav className="tabs no-print" aria-label="Sections">
        {TABS.map((t) => (
          <button
            key={t.id}
            className={`tab ${tab === t.id ? 'active' : ''}`}
            onClick={() => setTab(t.id)}
          >
            {t.label}
            {t.id === 'requests' && pending > 0 && <span className="tab-badge">{pending}</span>}
            {t.id === 'trades' && unread > 0 && <span className="tab-badge">{unread}</span>}
          </button>
        ))}
      </nav>

      {syncNotice && (
        <div className="sync-banner no-print" role="status">
          <span>{syncNotice}</span>
          <button className="btn tiny ghost" onClick={() => void refresh()}>
            Refresh
          </button>
          <button
            className="sync-banner-close"
            aria-label="Dismiss"
            onClick={dismissSyncNotice}
          >
            ×
          </button>
        </div>
      )}

      <main className="app-main">
        {tab === 'access' ? (
          <AccessView weekStart={weekStart} />
        ) : !plan ? (
          <div className="empty-state">Building this week&apos;s schedule…</div>
        ) : tab === 'schedule' ? (
          <ScheduleView
            state={state}
            weekStart={weekStart}
            plan={plan}
            gaps={gaps}
            ruleIssues={ruleConflicts}
            onOpenRules={() => setTab('rules')}
            actions={actions}
            language={language}
          />
        ) : tab === 'requests' ? (
          <RequestsView state={state} actions={actions} />
        ) : tab === 'team' ? (
          <TeamView state={state} actions={actions} />
        ) : tab === 'coverage' ? (
          <CoverageView state={state} actions={actions} />
        ) : tab === 'rules' ? (
          <RulesView state={state} weekStart={weekStart} plan={plan} actions={actions} />
        ) : tab === 'trades' ? (
          <TradesView onNotifications={setUnread} />
        ) : tab === 'activity' ? (
          <ActivityView />
        ) : (
          <AccessView weekStart={weekStart} />
        )}
      </main>

      <footer className="app-footer no-print">
        <span>
          Saved to the manager desk — every manager and staff request sees the same rota. Use{' '}
          <strong>Print</strong> for the staff-room copy with its sign-in QR code.
        </span>
        <span className="footer-note">
          Auto-scheduler · staff sign in with the printed QR + their own PIN.
        </span>
      </footer>
    </div>
  );
}
