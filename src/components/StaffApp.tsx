import { useEffect, useMemo, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import {
  api,
  ApiError,
  clearSessionToken,
  formatDateTime,
  saveSessionToken,
} from '../lib/api';
import type {
  StaffCycle,
  StaffPayload,
  StaffShift,
  Trade,
  TradesResponse,
} from '../lib/accessTypes';
import { roleColor, roleName, type Language, type RoleId } from '../types';
import {
  formatWeekLang,
  monthDayLang,
  roleNameLang,
  weekdayLang,
} from '../lib/i18n';
import {
  WEEKDAYS,
  WEEKDAYS_SHORT,
  addDays,
  formatMonthDay,
  formatShortRange,
  formatTime,
  formatWeek,
  toISODate,
  toMin,
  weekDates,
  weekdayOf,
} from '../lib/time';
import { extraSummary } from '../lib/extra';
import '../staff.css';

type RequestTab = 'leave' | 'extra';

function messageOf(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return 'Something went wrong. Please try again.';
}

function DayHead({ date, language = 'en' }: { date: string; language?: Language }) {
  return (
    <div className="staff-day-head">
      <span className="staff-day-name">{weekdayLang(language, date)}</span>
      <span className="staff-day-date">{monthDayLang(language, date)}</span>
    </div>
  );
}

function ShiftCard({
  shift,
  action,
  language = 'en',
}: {
  shift: StaffShift;
  action?: ReactNode;
  language?: Language;
}) {
  const color = roleColor(shift.role);
  return (
    <article className="staff-shift" style={{ borderLeftColor: color }}>
      <div className="staff-shift-top">
        <span className="staff-shift-time">
          {formatTime(shift.start)} – {formatTime(shift.end)}
        </span>
        <span className="staff-role-chip" style={{ color, borderColor: color }}>
          {roleNameLang(language, shift.role)}
        </span>
      </div>
      <div className="staff-shift-label">{shift.label}</div>
      <div className="staff-shift-meta">{shift.locationName}</div>
      {action && <div className="staff-shift-action no-print">{action}</div>}
    </article>
  );
}

function Brand({ subtitle }: { subtitle: string }) {
  return (
    <div className="staff-brand">
      <span className="staff-brand-mark" aria-hidden="true">
        SM
      </span>
      <span className="staff-brand-copy">
        <strong>Staff rota</strong>
        <span>{subtitle}</span>
      </span>
    </div>
  );
}

export default function StaffApp({ token }: { token: string }) {
  const today = toISODate(new Date());
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<StaffPayload | null>(null);
  const [cycle, setCycle] = useState<StaffCycle | null>(null);
  const [expired, setExpired] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [selectedWeek, setSelectedWeek] = useState('');
  const [selectedEmployee, setSelectedEmployee] = useState('');
  const [pin, setPin] = useState('');
  const [showPin, setShowPin] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [ackBusy, setAckBusy] = useState(false);
  const [requestTab, setRequestTab] = useState<RequestTab>('leave');
  const [leaveStart, setLeaveStart] = useState(today);
  const [leaveEnd, setLeaveEnd] = useState(today);
  const [leaveNote, setLeaveNote] = useState('');
  const [leaveBusy, setLeaveBusy] = useState(false);
  const [leaveError, setLeaveError] = useState('');
  const [leaveMessage, setLeaveMessage] = useState('');
  const [extraDate, setExtraDate] = useState(today);
  const [extraStart, setExtraStart] = useState('09:00');
  const [extraEnd, setExtraEnd] = useState('13:00');
  const [extraNote, setExtraNote] = useState('');
  const [extraRepeat, setExtraRepeat] = useState<'once' | 'weekly'>('once');
  const [localLanguage, setLocalLanguage] = useState<Language | null>(null);
  const employeeLanguage: Language = data?.employee.language === 'es' ? 'es' : 'en';
  const lang = localLanguage ?? employeeLanguage;
  const es = lang === 'es';

  async function changeLanguage(next: Language) {
    setLocalLanguage(next);
    try {
      await api('/api/staff/language', {
        method: 'POST',
        body: JSON.stringify({ language: next }),
      });
      setData((current) =>
        current
          ? {
              ...current,
              employee: { ...current.employee, language: next },
            }
          : current,
      );
    } catch {
      setLocalLanguage(null);
    }
  }
  const [extraWeekdays, setExtraWeekdays] = useState<number[]>([weekdayOf(today)]);
  const [extraUntil, setExtraUntil] = useState(addDays(today, 28));
  const [extraBusy, setExtraBusy] = useState(false);
  const [extraError, setExtraError] = useState('');
  const [extraMessage, setExtraMessage] = useState('');
  const [trades, setTrades] = useState<Trade[]>([]);
  const [tradeMinHours, setTradeMinHours] = useState(48);
  const [tradeBusy, setTradeBusy] = useState('');
  const [tradeError, setTradeError] = useState('');
  const [tradeNotice, setTradeNotice] = useState('');
  const [tradeLinks, setTradeLinks] = useState<Record<string, string>>({});

  async function loadTrades() {
    try {
      const result = await api<TradesResponse>('/api/staff/trades');
      setTrades(result.trades);
      setTradeMinHours(result.minHours);
    } catch {
      // The rota still works if the trade board cannot be loaded.
    }
  }

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    setExpired(false);

    async function boot() {
      try {
        const me = await api<StaffPayload>('/api/staff/me');
        if (cancelled) return;
        setData(me);
        setSelectedWeek(me.currentWeek);
        setLoading(false);
        void loadTrades();
        return;
      } catch (err) {
        if (!(err instanceof ApiError) || err.status !== 401) {
          if (!cancelled) {
            setError(messageOf(err));
            setLoading(false);
          }
          return;
        }
      }

      try {
        const info = await api<StaffCycle>(`/api/staff/cycle/${encodeURIComponent(token)}`);
        if (cancelled) return;
        setCycle(info);
        setSelectedEmployee(info.staff[0]?.id ?? '');
        setLoading(false);
      } catch (err) {
        if (cancelled) return;
        setLoading(false);
        if (err instanceof ApiError && err.status === 410) {
          setExpired(true);
        } else {
          setError(messageOf(err));
        }
      }
    }

    void boot();
    return () => {
      cancelled = true;
    };
  }, [token]);

  const activeWeek = data ? selectedWeek || data.currentWeek : '';
  const weekInfo = data?.weeks.find((week) => week.weekStart === activeWeek) ?? null;
  const weekPublished = Boolean(weekInfo?.published);
  const weekAssignments = useMemo(
    () => (data ? data.assignments.filter((shift) => shift.weekStart === activeWeek) : []),
    [data, activeWeek],
  );
  const weekTeam = useMemo(
    () => (data ? data.team.filter((shift) => shift.weekStart === activeWeek) : []),
    [data, activeWeek],
  );
  const weekCounts = useMemo(
    // Match by date range: the hotel's week may start on Sunday or Monday.
    () =>
      data
        ? data.teamCounts.filter(
            (count) => count.date >= activeWeek && count.date <= addDays(activeWeek, 6),
          )
        : [],
    [data, activeWeek],
  );
  const days = activeWeek ? weekDates(activeWeek) : [];
  const ackedAt = data?.acknowledgements.find((row) => row.week_start === activeWeek)?.at ?? '';
  const totalMinutes = weekAssignments.reduce((sum, shift) => {
    const start = toMin(shift.start);
    const end = toMin(shift.end);
    return sum + (end > start ? end - start : end + 24 * 60 - start);
  }, 0);
  const totalHours = Math.round((totalMinutes / 60) * 10) / 10;
  const shiftLabel =
    weekAssignments.length === 1 ? '1 shift' : `${weekAssignments.length} shifts`;
  const hotels = data?.locations.map((location) => location.name).join(' · ') || 'No hotel assigned';
  const teamDays = [...new Set(weekTeam.map((shift) => shift.date))].sort();
  const countDays = [...new Set(weekCounts.map((count) => count.date))].sort();
  const myTrades = data ? trades.filter((trade) => trade.poster?.id === data.employee.id) : [];
  const colleagueTrades = data
    ? trades.filter((trade) => trade.status === 'open' && trade.poster?.id !== data.employee.id)
    : [];

  async function refresh() {
    const me = await api<StaffPayload>('/api/staff/me');
    setData(me);
    setSelectedWeek((current) =>
      me.weeks.some((week) => week.weekStart === current) ? current : me.currentWeek,
    );
    void loadTrades();
    return me;
  }

  function hoursUntilShift(shift: StaffShift): number {
    return (new Date(`${shift.date}T${shift.start}:00`).getTime() - Date.now()) / 3600000;
  }

  function openTradeFor(assignmentId: string): Trade | undefined {
    return trades.find(
      (trade) =>
        trade.status === 'open' &&
        trade.assignmentId === assignmentId &&
        trade.poster?.id === data?.employee.id,
    );
  }

  async function offerTrade(shift: StaffShift) {
    setTradeBusy(shift.id);
    setTradeError('');
    setTradeNotice('');
    try {
      const result = await api<{ trade: Trade; link: string }>('/api/staff/trades', {
        method: 'POST',
        body: JSON.stringify({ assignmentId: shift.id }),
      });
      setTradeLinks((current) => ({ ...current, [result.trade.id]: result.link }));
      setTradeNotice('Your shift is up for trade. Send the link to whoever can take it.');
      await loadTrades();
    } catch (err) {
      setTradeError(messageOf(err));
    } finally {
      setTradeBusy('');
    }
  }

  async function withdrawTrade(trade: Trade) {
    if (!window.confirm('Withdraw this shift from the trade board?')) return;
    setTradeBusy(trade.id);
    setTradeError('');
    setTradeNotice('');
    try {
      await api(`/api/staff/trades/${encodeURIComponent(trade.id)}/cancel`, { method: 'POST' });
      await loadTrades();
      setTradeNotice('Trade withdrawn.');
    } catch (err) {
      setTradeError(messageOf(err));
    } finally {
      setTradeBusy('');
    }
  }

  async function copyTradeLink(trade: Trade) {
    const link =
      tradeLinks[trade.id] ||
      (trade.token ? `${window.location.origin}/trade/${trade.token}` : '');
    if (!link) {
      setTradeError('That link is not available — withdraw the trade and offer it again.');
      return;
    }
    try {
      await navigator.clipboard.writeText(link);
      setTradeNotice('Link copied. Send it to the person taking the shift.');
    } catch {
      setTradeError('Copy the link from the box instead.');
    }
  }

  function handleActionError(err: unknown) {
    if (err instanceof ApiError && err.status === 401) {
      window.location.reload();
      return;
    }
    setError(messageOf(err));
  }

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!cycle) return;
    if (!selectedEmployee) {
      setError('Choose your name from the list.');
      return;
    }
    if (!/^\d{4,8}$/.test(pin)) {
      setError('Enter the PIN your manager gave you — usually your employee number.');
      return;
    }
    setSigningIn(true);
    setError('');
    setNotice('');
    try {
      const result = await api<{ token?: string }>('/api/staff/login', {
        method: 'POST',
        body: JSON.stringify({ token, employeeId: selectedEmployee, pin }),
      });
      saveSessionToken('staff', result.token);
      const me = await api<StaffPayload>('/api/staff/me');
      setData(me);
      setSelectedWeek(me.currentWeek);
      void loadTrades();
      setPin('');
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setSigningIn(false);
    }
  }

  async function signOut() {
    try {
      await api('/api/staff/logout', { method: 'POST' });
    } catch {
      // Even if the request fails, reload so the page checks the session again.
    }
    clearSessionToken('staff');
    window.location.reload();
  }

  async function acknowledge() {
    if (!data) return;
    setAckBusy(true);
    setError('');
    try {
      const result = await api<{ at: string }>('/api/staff/ack', {
        method: 'POST',
        body: JSON.stringify({ weekStart: activeWeek }),
      });
      setData({
        ...data,
        acknowledgements: [
          ...data.acknowledgements.filter((row) => row.week_start !== activeWeek),
          { week_start: activeWeek, at: result.at },
        ],
      });
      setNotice("Thanks — you're marked as seen for this week.");
    } catch (err) {
      handleActionError(err);
    } finally {
      setAckBusy(false);
    }
  }

  async function submitLeave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!leaveStart || !leaveEnd || leaveEnd < leaveStart) {
      setLeaveError('Choose a valid first and last day off.');
      return;
    }
    setLeaveBusy(true);
    setLeaveError('');
    setLeaveMessage('');
    try {
      await api('/api/staff/leave', {
        method: 'POST',
        body: JSON.stringify({ start: leaveStart, end: leaveEnd, note: leaveNote.trim() }),
      });
      setLeaveNote('');
      setLeaveMessage('Request sent — your manager will review it.');
      await refresh();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        window.location.reload();
        return;
      }
      setLeaveError(messageOf(err));
    } finally {
      setLeaveBusy(false);
    }
  }

  async function submitExtra(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!extraDate || !extraStart || !extraEnd || extraEnd <= extraStart) {
      setExtraError('Choose a valid date and time window.');
      return;
    }
    if (extraRepeat === 'weekly') {
      if (!extraWeekdays.length) {
        setExtraError('Choose at least one day of the week.');
        return;
      }
      if (!extraUntil || extraUntil < extraDate) {
        setExtraError('Choose a last day on or after the first date.');
        return;
      }
    }
    setExtraBusy(true);
    setExtraError('');
    setExtraMessage('');
    try {
      await api('/api/staff/extra', {
        method: 'POST',
        body: JSON.stringify({
          date: extraDate,
          start: extraStart,
          end: extraEnd,
          note: extraNote.trim(),
          repeat: extraRepeat,
          weekdays: extraRepeat === 'weekly' ? extraWeekdays : undefined,
          until: extraRepeat === 'weekly' ? extraUntil : undefined,
        }),
      });
      setExtraNote('');
      setExtraMessage('Added — your manager can use this when covering gaps.');
      await refresh();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        window.location.reload();
        return;
      }
      setExtraError(messageOf(err));
    } finally {
      setExtraBusy(false);
    }
  }

  if (loading) {
    return (
      <div className="staff-app">
        <div className="staff-loading" role="status">
          <span className="staff-brand-mark" aria-hidden="true">
            SM
          </span>
          <div className="staff-loading-bar" />
          <p>Opening your rota…</p>
        </div>
      </div>
    );
  }

  if (!data && expired) {
    return (
      <div className="staff-app">
        <div className="staff-login-wrap">
          <div className="staff-login-card staff-center">
            <span className="staff-alert-mark" aria-hidden="true">
              !
            </span>
            <h1>This sign-in code has expired</h1>
            <p className="staff-login-lede">
              Scan the newest printed schedule, or ask your manager for the current code.
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (!data && cycle) {
    const hasStaff = cycle.staff.length > 0;
    return (
      <div className="staff-app">
        <div className="staff-login-wrap">
          <div className="staff-login-card">
            <Brand subtitle={cycle.location.name} />
            <p className="staff-eyebrow">Staff sign-in</p>
            <h1>See your shifts</h1>
            <p className="staff-login-lede">
              Choose your name and enter the PIN your manager gave you — usually your employee
              number.
            </p>

            {error && (
              <div className="staff-error" role="alert">
                <span>{error}</span>
              </div>
            )}

            {hasStaff ? (
              <form className="staff-login-form" onSubmit={signIn}>
                <label className="staff-field">
                  <span>Your name</span>
                  <select
                    value={selectedEmployee}
                    onChange={(event) => setSelectedEmployee(event.target.value)}
                    aria-label="Your name"
                  >
                    {cycle.staff.map((person) => (
                      <option key={person.id} value={person.id}>
                        {person.displayName}
                      </option>
                    ))}
                  </select>
                </label>

                <p className="staff-login-foot staff-login-foot--tight">
                  Don&apos;t see your name? Ask your manager for a PIN.
                </p>

                <label className="staff-field">
                  <span>Your PIN</span>
                  <div className="staff-pin-wrap">
                    <input
                      type={showPin ? 'text' : 'password'}
                      inputMode="numeric"
                      pattern="[0-9]*"
                      maxLength={8}
                      autoComplete="one-time-code"
                      value={pin}
                      onChange={(event) =>
                        setPin(event.target.value.replace(/\D/g, '').slice(0, 8))
                      }
                      placeholder="4–8 digits"
                      aria-label="Your PIN"
                    />
                    <button type="button" onClick={() => setShowPin((value) => !value)}>
                      {showPin ? 'Hide' : 'Show'}
                    </button>
                  </div>
                </label>

                <button
                  className="staff-btn staff-btn--primary staff-btn--wide"
                  type="submit"
                  disabled={signingIn}
                >
                  {signingIn ? 'Opening…' : 'Open my rota'}
                </button>
              </form>
            ) : (
              <div className="staff-empty">
                No staff PINs are set up for {cycle.location.name} yet. Ask your manager.
              </div>
            )}

            <p className="staff-login-foot">
              This code is valid until {formatDateTime(cycle.endsAt)}. Scan the newest printed
              rota when it expires.
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="staff-app">
        <div className="staff-login-wrap">
          <div className="staff-login-card staff-center">
            <span className="staff-alert-mark" aria-hidden="true">
              !
            </span>
            <h1>We couldn’t open the rota</h1>
            <p className="staff-login-lede">{error || 'Please try again in a moment.'}</p>
            <button
              className="staff-btn staff-btn--ghost"
              type="button"
              onClick={() => window.location.reload()}
            >
              Try again
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="staff-app">
      <header className="staff-top">
        <div className="staff-top-inner">
          <Brand subtitle={hotels} />
          <div className="staff-user">
            <span>
              {es ? 'Hola' : 'Hi'}, {data.employee.firstName}
            </span>
            <button
              className="staff-lang-toggle"
              type="button"
              title="Cambiar idioma / Change language"
              onClick={() => void changeLanguage(es ? 'en' : 'es')}
            >
              {es ? 'EN' : 'ES'}
            </button>
            <button className="staff-signout" type="button" onClick={signOut}>
              {es ? 'Salir' : 'Sign out'}
            </button>
          </div>
        </div>
      </header>

      <main className="staff-main">
        <section className="staff-hero">
          <p className="staff-eyebrow">
            {weekPublished
              ? activeWeek === data.currentWeek
                ? es
                  ? 'Esta semana de un vistazo'
                  : 'This week at a glance'
                : formatWeekLang(lang, activeWeek)
              : es
                ? 'Aún no publicado'
                : 'Not published yet'}
          </p>
          <h1>
            {weekPublished
              ? es
                ? 'Aquí está tu semana.'
                : 'Here’s your week.'
              : es
                ? 'Tu horario está en camino.'
                : 'Your rota is on its way.'}
          </h1>
          <p>
            {weekPublished
              ? es
                ? 'Tus turnos, días libres y quién más trabaja — todo en un lugar.'
                : 'Your shifts, time off and who else is on — all in one place.'
              : es
                ? `Tu gerente aún está terminando ${
                    activeWeek === data.currentWeek ? 'esta semana' : 'esa semana'
                  }. Vuelve cuando esté aprobada.`
                : `Your manager is still finishing ${
                    activeWeek === data.currentWeek ? 'this week' : 'that week'
                  }. Check back after it’s approved.`}
          </p>
          {weekPublished && (
            <div className="staff-hero-stats">
              <div className="staff-stat">
                <strong>{shiftLabel}</strong>
                <span>{es ? 'programados' : 'scheduled'}</span>
              </div>
              <div className="staff-stat">
                <strong>{totalHours} h</strong>
                <span>{es ? 'horas en total' : 'total hours'}</span>
              </div>
            </div>
          )}
        </section>

        <nav className="staff-week-tabs" aria-label="Choose a week">
          {data.weeks.map((week) => {
            const active = week.weekStart === activeWeek;
            return (
              <button
                key={week.weekStart}
                type="button"
                className={`staff-week-tab ${active ? 'is-active' : ''} ${
                  week.published ? '' : 'is-draft'
                }`}
                aria-pressed={active}
                onClick={() => setSelectedWeek(week.weekStart)}
              >
                <span>{formatWeekLang(lang, week.weekStart)}</span>
                <small>
                  {week.weekStart === data.currentWeek
                    ? es
                      ? 'Esta semana'
                      : 'This week'
                    : week.published
                      ? es
                        ? 'Publicado'
                        : 'Published'
                      : es
                        ? 'Sin publicar'
                        : 'Not published'}
                </small>
              </button>
            );
          })}
        </nav>

        <p className="staff-checkin-note">
          {es
            ? 'Al abrir esta página, tu gerente sabe que viste el horario más reciente. No es un fichaje.'
            : 'Opening this page lets your manager know you’ve seen the latest rota. It is not a clock-in.'}
        </p>

        {error && (
          <div className="staff-error" role="alert">
            <span>{error}</span>
            <button type="button" onClick={() => setError('')} aria-label="Dismiss">
              ×
            </button>
          </div>
        )}
        {notice && (
          <div className="staff-notice" role="status">
            <span>{notice}</span>
            <button type="button" onClick={() => setNotice('')} aria-label="Dismiss">
              ×
            </button>
          </div>
        )}

        {data.settings.requireAck && weekPublished && !ackedAt && (
          <div className="staff-ack">
            <div>
              <strong>
                {es ? 'Confirma que viste este horario.' : 'Please confirm you’ve seen this rota.'}
              </strong>
              <span>
                {es
                  ? 'Así tu gerente sabe que todos tienen la última versión.'
                  : 'It lets your manager know everyone has the latest version.'}
              </span>
            </div>
            <button
              className="staff-btn staff-btn--primary"
              type="button"
              onClick={acknowledge}
              disabled={ackBusy}
            >
              {ackBusy ? (es ? 'Guardando…' : 'Saving…') : es ? 'Ya lo vi' : 'I’ve seen it'}
            </button>
          </div>
        )}
        {ackedAt && weekPublished && (
          <div className="staff-seen">
            <span aria-hidden="true">✓</span> {es ? 'Visto' : 'Seen'} {formatDateTime(ackedAt)}
          </div>
        )}

        <section className="staff-section">
          <div className="staff-section-head">
            <h2>{es ? 'Mis turnos' : 'My shifts'}</h2>
            <span className="staff-section-note">
              {weekPublished
                ? weekAssignments.length
                  ? shiftLabel
                  : es
                    ? 'Sin turnos esta semana'
                    : 'No shifts this week'
                : es
                  ? 'Esperando aprobación'
                  : 'Waiting for approval'}
            </span>
          </div>

          {!weekPublished ? (
            <div className="staff-note staff-note--amber">
              {es
                ? `${activeWeek === data.currentWeek ? 'Esta semana' : 'Esa semana'} aún no está publicada. Tu gerente todavía está trabajando en ella.`
                : `${activeWeek === data.currentWeek ? 'This week' : 'That week'} isn’t published yet. Your manager is still working on it.`}
            </div>
          ) : weekAssignments.length === 0 ? (
            <div className="staff-empty">
              {es ? 'No hay turnos programados esta semana.' : 'No shifts scheduled this week.'}
            </div>
          ) : (
            <div className="staff-days">
              {days.map((date) => {
                const shifts = weekAssignments.filter(
                  (shift) => shift.date === date,
                );
                return (
                  <div className={`staff-day ${shifts.length ? '' : 'is-off'}`} key={date}>
                    <DayHead date={date} language={lang} />
                    <div className="staff-day-body">
                      {shifts.length ? (
                        shifts.map((shift) => {
                          const offered = openTradeFor(shift.id);
                          const canOffer =
                            weekPublished &&
                            data.settings.tradesEnabled &&
                            hoursUntilShift(shift) >= tradeMinHours;
                          return (
                            <ShiftCard
                              key={shift.id}
                              shift={shift}
                              action={
                                offered ? (
                                  <span className="staff-trade-tag">Up for trade</span>
                                ) : canOffer ? (
                                  <button
                                    className="staff-trade-btn"
                                    type="button"
                                    disabled={tradeBusy === shift.id}
                                    onClick={() => void offerTrade(shift)}
                                  >
                                    {tradeBusy === shift.id ? 'Offering…' : 'Offer to trade'}
                                  </button>
                                ) : undefined
                              }
                            />
                          );
                        })
                      ) : (
                        <span className="staff-off">Off</span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {data.settings.teamVisibility !== 'own' && (
          <section className="staff-section">
            <div className="staff-section-head">
              <h2>{es ? 'Quién trabaja' : 'Who’s on'}</h2>
              <span className="staff-section-note">
                {data.settings.teamVisibility === 'names'
                  ? 'First name and last initial'
                  : 'Colleagues only — no names'}
              </span>
            </div>

            {!weekPublished ? (
              <div className="staff-note">The team list appears when the week is published.</div>
            ) : data.settings.teamVisibility === 'names' ? (
              teamDays.length ? (
                <div>
                  {teamDays.map((date) => (
                    <div className="staff-team-day" key={date}>
                      <DayHead date={date} language={lang} />
                      <div className="staff-team-rows">
                        {weekTeam
                          .filter((shift) => shift.date === date)
                          .map((shift) => (
                            <div className="staff-team-row" key={shift.id}>
                              <div>
                                <div className="staff-team-name">{shift.displayName}</div>
                                <div className="staff-team-meta">
                                  {shift.label} · {roleName(shift.role)} · {shift.locationName}
                                </div>
                              </div>
                              <div className="staff-team-time">
                                {formatTime(shift.start)}–{formatTime(shift.end)}
                              </div>
                            </div>
                          ))}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="staff-empty">No one else is scheduled this week.</div>
              )
            ) : countDays.length ? (
              <div>
                {countDays.map((date) => (
                  <div className="staff-team-day" key={date}>
                    <DayHead date={date} language={lang} />
                    <div className="staff-team-rows">
                      {weekCounts
                        .filter((count) => count.date === date)
                        .map((count) => (
                          <div
                            className="staff-team-count"
                            key={`${count.date}-${count.locationId}`}
                          >
                            <div>
                              <strong>
                                {count.people} colleague{count.people === 1 ? '' : 's'} on
                              </strong>
                              <span className="staff-team-meta">{count.locationName}</span>
                            </div>
                            <div className="staff-role-chips">
                              {Object.entries(count.roles)
                                .filter(([, number]) => (number ?? 0) > 0)
                                .map(([role]) => (
                                  <span
                                    className="staff-role-chip"
                                    key={role}
                                    style={{
                                      color: roleColor(role as RoleId),
                                      borderColor: roleColor(role as RoleId),
                                    }}
                                  >
                                    {roleName(role as RoleId)}
                                  </span>
                                ))}
                            </div>
                          </div>
                        ))}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="staff-empty">No colleagues are scheduled this week.</div>
            )}
          </section>
        )}

        {data.settings.tradesEnabled && (
          <section className="staff-section">
            <div className="staff-section-head">
              <h2>{es ? 'Cambios de turno' : 'Shift trades'}</h2>
              <span className="staff-section-note">
                At least {tradeMinHours} hours ahead
              </span>
            </div>
            <p className="staff-note">
              Put a published shift up for trade, then send its link to the person taking it. They
              confirm with their PIN — your manager is told when it is offered and when it is
              picked up.
            </p>

            {tradeError && (
              <div className="staff-error" role="alert">
                <span>{tradeError}</span>
                <button type="button" onClick={() => setTradeError('')} aria-label="Dismiss">
                  ×
                </button>
              </div>
            )}
            {tradeNotice && (
              <div className="staff-notice" role="status">
                <span>{tradeNotice}</span>
                <button type="button" onClick={() => setTradeNotice('')} aria-label="Dismiss">
                  ×
                </button>
              </div>
            )}

            <div className="staff-section-head staff-subhead">
              <h3>{es ? 'Mis ofertas' : 'My offers'}</h3>
              <span className="staff-section-note">
                {myTrades.length ? `${myTrades.length} shift${myTrades.length === 1 ? '' : 's'}` : 'None yet'}
              </span>
            </div>
            {myTrades.length === 0 ? (
              <div className="staff-empty">
                No shifts offered. Use “Offer to trade” on a shift that is more than{' '}
                {tradeMinHours} hours away.
              </div>
            ) : (
              <div className="staff-trade-list">
                {myTrades.map((trade) => {
                  const link =
                    tradeLinks[trade.id] ||
                    (trade.token ? `${window.location.origin}/trade/${trade.token}` : '');
                  return (
                    <div className="staff-trade-card" key={trade.id}>
                      <div className="staff-request-top">
                        <span className="staff-request-title">
                          {formatMonthDay(trade.date)} · {formatTime(trade.start)}–{formatTime(trade.end)}
                        </span>
                        <span className={`staff-status staff-status--${trade.status === 'open' ? 'pending' : trade.status === 'claimed' ? 'approved' : 'denied'}`}>
                          {trade.status === 'open'
                            ? 'Waiting for pickup'
                            : trade.status === 'claimed'
                              ? `Taken by ${trade.claimer?.displayName || 'a colleague'}`
                              : trade.status === 'expired'
                                ? 'Expired'
                                : 'Withdrawn'}
                        </span>
                      </div>
                      <div className="staff-trade-meta">
                        {trade.label} · {trade.locationName}
                      </div>
                      {trade.status === 'open' && link && (
                        <div className="staff-trade-link">
                          <input readOnly value={link} aria-label="Trade link" onFocus={(event) => event.currentTarget.select()} />
                          <button className="staff-btn staff-btn--ghost" type="button" onClick={() => void copyTradeLink(trade)}>
                            Copy link
                          </button>
                          <button
                            className="staff-btn staff-btn--ghost"
                            type="button"
                            disabled={tradeBusy === trade.id}
                            onClick={() => void withdrawTrade(trade)}
                          >
                            Withdraw
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            <div className="staff-section-head staff-subhead">
              <h3>{es ? 'Disponibles de compañeros' : 'Available from colleagues'}</h3>
              <span className="staff-section-note">Ask them for their link</span>
            </div>
            {colleagueTrades.length === 0 ? (
              <div className="staff-empty">No shifts are up for trade right now.</div>
            ) : (
              <div className="staff-trade-list">
                {colleagueTrades.map((trade) => (
                  <div className="staff-trade-card" key={trade.id}>
                    <div className="staff-request-top">
                      <span className="staff-request-title">
                        {formatMonthDay(trade.date)} · {formatTime(trade.start)}–{formatTime(trade.end)}
                      </span>
                      <span className="staff-status staff-status--pending">Open</span>
                    </div>
                    <div className="staff-trade-meta">
                      {trade.poster?.displayName || 'A colleague'} · {trade.label} ·{' '}
                      {trade.locationName}
                    </div>
                    <p className="staff-trade-hint">
                      Ask {trade.poster?.displayName || 'them'} to send you the trade link, then
                      open it and confirm with your PIN.
                    </p>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        <section className="staff-section">
          <div className="staff-section-head">
            <h2>{es ? 'Días libres y horas extra' : 'Time off & extra hours'}</h2>
            <span className="staff-section-note">
              {es ? 'Enviado a tu gerente' : 'Sent to your manager'}
            </span>
          </div>

          <div className="staff-request-tabs" role="tablist" aria-label="Request type">
            <button
              type="button"
              className={requestTab === 'leave' ? 'is-active' : ''}
              onClick={() => setRequestTab('leave')}
              role="tab"
              aria-selected={requestTab === 'leave'}
            >
              Time off
            </button>
            <button
              type="button"
              className={requestTab === 'extra' ? 'is-active' : ''}
              onClick={() => setRequestTab('extra')}
              role="tab"
              aria-selected={requestTab === 'extra'}
            >
              Extra hours
            </button>
          </div>

          {requestTab === 'leave' ? (
            <>
              <form className="staff-form" onSubmit={submitLeave}>
                <div className="staff-form-row">
                  <label className="staff-field">
                    <span>First day off</span>
                    <input
                      type="date"
                      value={leaveStart}
                      min={today}
                      onChange={(event) => {
                        const value = event.target.value;
                        setLeaveStart(value);
                        if (leaveEnd < value) setLeaveEnd(value);
                      }}
                      required
                    />
                  </label>
                  <label className="staff-field">
                    <span>Last day off</span>
                    <input
                      type="date"
                      value={leaveEnd}
                      min={leaveStart || today}
                      onChange={(event) => setLeaveEnd(event.target.value)}
                      required
                    />
                  </label>
                </div>
                <label className="staff-field">
                  <span>Note (optional)</span>
                  <input
                    type="text"
                    value={leaveNote}
                    maxLength={200}
                    placeholder="e.g. family trip"
                    onChange={(event) => setLeaveNote(event.target.value)}
                  />
                </label>
                {leaveError && (
                  <div className="staff-error" role="alert">
                    <span>{leaveError}</span>
                  </div>
                )}
                {leaveMessage && <div className="staff-notice">{leaveMessage}</div>}
                <button
                  className="staff-btn staff-btn--primary"
                  type="submit"
                  disabled={leaveBusy}
                >
                  {leaveBusy ? 'Sending…' : 'Send time-off request'}
                </button>
              </form>

              <div className="staff-list">
                {data.leaveRequests.length === 0 ? (
                  <div className="staff-empty">No time-off requests yet.</div>
                ) : (
                  data.leaveRequests.map((request) => (
                    <div className="staff-request" key={request.id}>
                      <div className="staff-request-top">
                        <span className="staff-request-title">
                          {formatShortRange(request.start, request.end)}
                        </span>
                        <span className={`staff-status staff-status--${request.status}`}>
                          {request.status === 'pending'
                            ? 'Waiting'
                            : request.status === 'approved'
                              ? 'Approved'
                              : 'Not approved'}
                        </span>
                      </div>
                      {request.note && (
                        <p className="staff-request-note">“{request.note}”</p>
                      )}
                    </div>
                  ))
                )}
              </div>
            </>
          ) : (
            <>
              <form className="staff-form" onSubmit={submitExtra}>
                <div className="staff-form-row">
                  <label className="staff-field">
                    <span>{extraRepeat === 'weekly' ? 'First date' : 'Date'}</span>
                    <input
                      type="date"
                      value={extraDate}
                      min={today}
                      onChange={(event) => {
                        const value = event.target.value;
                        setExtraDate(value);
                        if (extraUntil < value) setExtraUntil(value);
                      }}
                      required
                    />
                  </label>
                  <label className="staff-field">
                    <span>Repeats</span>
                    <select
                      value={extraRepeat}
                      onChange={(event) =>
                        setExtraRepeat(event.target.value === 'weekly' ? 'weekly' : 'once')
                      }
                    >
                      <option value="once">One time only</option>
                      <option value="weekly">Every week</option>
                    </select>
                  </label>
                </div>
                {extraRepeat === 'weekly' && (
                  <>
                    <div className="staff-field">
                      <span>Days of the week</span>
                      <div className="staff-weekdays">
                        {WEEKDAYS_SHORT.map((day, index) => (
                          <button
                            key={day}
                            type="button"
                            className={`staff-weekday ${extraWeekdays.includes(index) ? 'is-on' : ''}`}
                            aria-pressed={extraWeekdays.includes(index)}
                            onClick={() =>
                              setExtraWeekdays((days) =>
                                days.includes(index)
                                  ? days.filter((d) => d !== index)
                                  : [...days, index].sort((a, b) => a - b),
                              )
                            }
                          >
                            {day}
                          </button>
                        ))}
                      </div>
                    </div>
                    <label className="staff-field">
                      <span>Last day this repeats</span>
                      <input
                        type="date"
                        value={extraUntil}
                        min={extraDate || today}
                        onChange={(event) => setExtraUntil(event.target.value)}
                        required
                      />
                    </label>
                  </>
                )}
                <div className="staff-form-row staff-form-row--times">
                  <label className="staff-field">
                    <span>From</span>
                    <input
                      type="time"
                      value={extraStart}
                      onChange={(event) => setExtraStart(event.target.value)}
                      required
                    />
                  </label>
                  <label className="staff-field">
                    <span>To</span>
                    <input
                      type="time"
                      value={extraEnd}
                      min={extraStart}
                      onChange={(event) => setExtraEnd(event.target.value)}
                      required
                    />
                  </label>
                </div>
                <label className="staff-field">
                  <span>Note (optional)</span>
                  <input
                    type="text"
                    value={extraNote}
                    maxLength={200}
                    placeholder="e.g. happy to do a split shift"
                    onChange={(event) => setExtraNote(event.target.value)}
                  />
                </label>
                {extraError && (
                  <div className="staff-error" role="alert">
                    <span>{extraError}</span>
                  </div>
                )}
                {extraMessage && <div className="staff-notice">{extraMessage}</div>}
                <button
                  className="staff-btn staff-btn--primary"
                  type="submit"
                  disabled={extraBusy}
                >
                  {extraBusy ? 'Adding…' : 'Add extra availability'}
                </button>
              </form>

              <div className="staff-list">
                {data.extra.length === 0 ? (
                  <div className="staff-empty">No extra availability added yet.</div>
                ) : (
                  [...data.extra]
                    .sort((a, b) => b.date.localeCompare(a.date))
                    .map((block) => (
                      <div className="staff-request" key={block.id}>
                        <div className="staff-request-top">
                          <span className="staff-request-title">{extraSummary(block)}</span>
                        </div>
                        {block.note && (
                          <p className="staff-request-note">“{block.note}”</p>
                        )}
                      </div>
                    ))
                )}
              </div>
            </>
          )}
        </section>

        <footer className="staff-footer">
          <p>If a shift looks wrong, speak to your manager.</p>
          <p>The staff rota is private — please don’t share your PIN or screenshots.</p>
        </footer>
      </main>
    </div>
  );
}
