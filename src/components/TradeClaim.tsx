import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, formatDateTime } from '../lib/api';
import type { TradeInfo } from '../lib/accessTypes';
import { CERTIFICATIONS, roleColor, roleName } from '../types';
import { formatMonthDay, formatTime } from '../lib/time';
import '../staff.css';

function messageOf(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return 'Something went wrong. Please try again.';
}

function certNames(ids: string[], names?: string[]): string {
  return ids
    .map(
      (id, index) =>
        names?.[index] ??
        CERTIFICATIONS.find((cert) => cert.id === id)?.name ??
        id.replace(/[-_]+/g, ' '),
    )
    .join(', ');
}

export default function TradeClaim({ token }: { token: string }) {
  const [info, setInfo] = useState<TradeInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [needPin, setNeedPin] = useState(false);
  const [employeeId, setEmployeeId] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [claimedBy, setClaimedBy] = useState('');

  useEffect(() => {
    let cancelled = false;
    api<TradeInfo>(`/api/trade/${encodeURIComponent(token)}`)
      .then((result) => {
        if (cancelled) return;
        setInfo(result);
        setEmployeeId(result.staff[0]?.id ?? '');
        setLoading(false);
      })
      .catch((cause) => {
        if (cancelled) return;
        setError(messageOf(cause));
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  async function claim(credentials?: { employeeId: string; pin: string }) {
    setBusy(true);
    setError('');
    try {
      const result = await api<{ employee: { displayName: string } }>(
        `/api/trade/${encodeURIComponent(token)}/claim`,
        {
          method: 'POST',
          body: JSON.stringify(credentials ?? {}),
        },
      );
      setClaimedBy(result.employee.displayName);
      if (info) {
        setInfo({
          ...info,
          trade: {
            ...info.trade,
            status: 'claimed',
            claimer: { id: '', name: '', displayName: result.employee.displayName },
          },
        });
      }
      setNeedPin(false);
      setNotice('Confirmed. The shift is yours and your manager has been notified.');
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 401 && !credentials) {
        setNeedPin(true);
        setError('Sign in with your PIN to confirm this shift.');
      } else {
        setError(messageOf(cause));
      }
    } finally {
      setBusy(false);
    }
  }

  async function confirmWithPin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!employeeId) {
      setError('Choose your name from the list.');
      return;
    }
    if (!/^\d{4,8}$/.test(pin)) {
      setError('Enter the PIN your manager gave you.');
      return;
    }
    await claim({ employeeId, pin });
  }

  if (loading) {
    return (
      <div className="staff-app">
        <div className="staff-loading" role="status">
          <span className="staff-brand-mark">SM</span>
          <p>Opening the shift trade…</p>
        </div>
      </div>
    );
  }

  const trade = info?.trade;

  if (!trade) {
    return (
      <div className="staff-app">
        <div className="staff-login-wrap">
          <div className="staff-login-card staff-center">
            <span className="staff-alert-mark">!</span>
            <h1>This trade link doesn’t work</h1>
            <p className="staff-login-lede">{error || 'Ask the person who sent it for a new link.'}</p>
          </div>
        </div>
      </div>
    );
  }

  const closed = trade.status !== 'open';
  const tradingOff = info ? !info.settings.tradesEnabled : false;
  const alreadyMine = claimedBy && trade.claimer?.displayName === claimedBy;

  return (
    <div className="staff-app">
      <div className="staff-login-wrap">
        <div className="staff-login-card trade-claim-card">
          <div className="staff-brand">
            <span className="staff-brand-mark" aria-hidden="true">
              SM
            </span>
            <span className="staff-brand-copy">
              <strong>Shift trade</strong>
              <span>{trade.locationName}</span>
            </span>
          </div>

          <p className="staff-eyebrow">A shift needs a new home</p>
          <h1>
            {formatMonthDay(trade.date)} · {formatTime(trade.start)}–{formatTime(trade.end)}
          </h1>
          <p className="staff-login-lede">
            {trade.poster?.displayName || 'A colleague'} is offering this shift. Check it fits
            before you confirm.
          </p>

          <div
            className="trade-claim-shift"
            style={{ borderLeftColor: roleColor(trade.role) }}
          >
            <div>
              <strong>{trade.label}</strong>
              <span>
                {roleName(trade.role)} · {trade.locationName}
              </span>
            </div>
            <span className="staff-role-chip" style={{ color: roleColor(trade.role), borderColor: roleColor(trade.role) }}>
              {formatTime(trade.start)}–{formatTime(trade.end)}
            </span>
          </div>

          {trade.requires.length > 0 && (
            <p className="trade-claim-cert">
              Needs: <strong>{certNames(trade.requires, trade.requireNames)}</strong>
            </p>
          )}
          {trade.note && <p className="staff-request-note">“{trade.note}”</p>}

          {error && (
            <div className="staff-error" role="alert">
              <span>{error}</span>
            </div>
          )}
          {notice && <div className="staff-notice">{notice}</div>}

          {closed ? (
            <div className="staff-note">
              {trade.status === 'claimed'
                ? alreadyMine
                  ? 'Confirmed — this shift is now on your rota.'
                  : `Already picked up by ${trade.claimer?.displayName || 'another colleague'}.`
                : trade.status === 'cancelled'
                  ? 'This trade was withdrawn by the person offering it.'
                  : 'This shift has already passed or is no longer available.'}
            </div>
          ) : tradingOff ? (
            <div className="staff-note">
              Shift trading is switched off by the manager right now. Speak to them if you need this
              shift covered.
            </div>
          ) : (
            <>
              {!needPin ? (
                <button
                  className="staff-btn staff-btn--primary staff-btn--wide"
                  type="button"
                  disabled={busy}
                  onClick={() => void claim()}
                >
                  {busy ? 'Confirming…' : 'Yes, I’ll take this shift'}
                </button>
              ) : (
                <form className="staff-login-form" onSubmit={confirmWithPin}>
                  <p className="staff-login-foot staff-login-foot--tight">
                    Taking a shift needs your staff PIN so the rota stays secure.
                  </p>
                  <label className="staff-field">
                    <span>Your name</span>
                    <select
                      value={employeeId}
                      onChange={(event) => setEmployeeId(event.target.value)}
                      aria-label="Your name"
                    >
                      {info?.staff.map((person) => (
                        <option key={person.id} value={person.id}>
                          {person.displayName}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="staff-field">
                    <span>Your PIN</span>
                    <input
                      type="password"
                      inputMode="numeric"
                      maxLength={8}
                      value={pin}
                      onChange={(event) => setPin(event.target.value.replace(/\D/g, '').slice(0, 8))}
                      placeholder="4–8 digits"
                      aria-label="Your PIN"
                    />
                  </label>
                  <button className="staff-btn staff-btn--primary staff-btn--wide" type="submit" disabled={busy}>
                    {busy ? 'Confirming…' : 'Confirm and take the shift'}
                  </button>
                </form>
              )}
              <p className="staff-login-foot">
                Offered {formatDateTime(trade.createdAt)}. Once you confirm, it moves straight to
                your rota and the manager is notified.
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
