import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, formatDateTime } from '../lib/api';
import type { NotificationItem, Trade, TradesResponse } from '../lib/accessTypes';
import { formatMonthDay, formatTime } from '../lib/time';
import '../trades.css';

interface Props {
  onNotifications?: (unread: number) => void;
}

interface TradesPayload extends TradesResponse {
  notifications?: { items: NotificationItem[]; unread: number };
}

function messageOf(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return 'Something went wrong.';
}

const STATUS_LABEL: Record<string, string> = {
  open: 'Open',
  claimed: 'Picked up',
  cancelled: 'Cancelled',
  expired: 'Expired',
};

export default function TradesView({ onNotifications }: Props) {
  const [data, setData] = useState<TradesPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');

  const load = useCallback(async () => {
    try {
      const result = await api<TradesPayload>('/api/trades');
      setData(result);
      setError('');
      onNotifications?.(result.notifications?.unread ?? 0);
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setLoading(false);
    }
  }, [onNotifications]);

  useEffect(() => {
    void load();
  }, [load]);

  async function toggleTrades() {
    if (!data) return;
    setBusy('toggle');
    setError('');
    try {
      await api('/api/trades/settings', {
        method: 'PUT',
        body: JSON.stringify({ enabled: !data.settings.tradesEnabled }),
      });
      setNotice(
        data.settings.tradesEnabled
          ? 'Shift trading is off. Staff can no longer offer shifts.'
          : 'Shift trading is on. Staff can offer published shifts.',
      );
      await load();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy('');
    }
  }

  async function cancelTrade(trade: Trade) {
    if (
      !window.confirm(
        `Cancel the ${trade.date} ${trade.start}–${trade.end} trade? The shift stays with ${trade.poster?.name || 'the team member'}.`,
      )
    ) {
      return;
    }
    setBusy(trade.id);
    setError('');
    try {
      await api(`/api/trades/${encodeURIComponent(trade.id)}/cancel`, { method: 'POST' });
      await load();
      setNotice('Trade cancelled.');
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy('');
    }
  }

  async function copyLink(trade: Trade) {
    if (!trade.token) return;
    const link = `${window.location.origin}/trade/${trade.token}`;
    try {
      await navigator.clipboard.writeText(link);
      setNotice('Trade link copied.');
    } catch {
      setError('Could not copy the link in this browser.');
    }
  }

  async function markNotificationsRead() {
    try {
      const result = await api<{ items: NotificationItem[]; unread: number }>(
        '/api/notifications/read',
        { method: 'POST', body: JSON.stringify({}) },
      );
      setData((current) => (current ? { ...current, notifications: result } : current));
      onNotifications?.(result.unread);
    } catch (cause) {
      setError(messageOf(cause));
    }
  }

  if (loading) {
    return <div className="empty-state">Opening the trade board…</div>;
  }

  if (!data) {
    return (
      <div className="empty-state">
        {error || 'The trade board could not be loaded.'}{' '}
        <button className="btn tiny" onClick={() => void load()}>
          Try again
        </button>
      </div>
    );
  }

  const trades = data.trades;
  const openTrades = trades.filter((trade) => trade.status === 'open');
  const atRisk = openTrades.filter((trade) => trade.atRisk);
  const claimed = trades.filter((trade) => trade.status === 'claimed').slice(0, 10);
  const notifications = data.notifications?.items ?? [];
  const unread = data.notifications?.unread ?? 0;
  const enabled = data.settings.tradesEnabled;

  return (
    <div className="trades-view">
      <div className="section-head">
        <div>
          <h2>Shift trades</h2>
          <p className="muted">
            Staff can offer a published shift at least {data.minHours} hours ahead. The person taking
            it opens the sender’s private link and confirms with their PIN — only then does the rota
            change. You are alerted when a shift is offered, picked up, or still open with under 24
            hours to go.
          </p>
        </div>
        <button
          className={`trade-toggle ${enabled ? 'on' : 'off'}`}
          type="button"
          onClick={() => void toggleTrades()}
          disabled={busy === 'toggle'}
          aria-pressed={enabled}
        >
          <span className="trade-toggle-track">
            <span className="trade-toggle-knob" />
          </span>
          {enabled ? 'Trading on' : 'Trading off'}
        </button>
      </div>

      {error && (
        <div className="banner warn">
          {error}
          <button className="btn tiny ghost" onClick={() => setError('')}>
            Dismiss
          </button>
        </div>
      )}
      {notice && (
        <div className="banner info">
          {notice}
          <button className="btn tiny ghost" onClick={() => setNotice('')}>
            Dismiss
          </button>
        </div>
      )}

      {!enabled && (
        <div className="trade-off-note">
          Shift trading is switched off. Existing trade links no longer accept pickups, and staff
          will not see “Offer to trade” on their rota.
        </div>
      )}

      {atRisk.length > 0 && (
        <div className="banner warn trade-risk-banner">
          <strong>
            {atRisk.length} trade{atRisk.length === 1 ? '' : 's'} still open with under 24 hours to
            go.
          </strong>{' '}
          {atRisk
            .slice(0, 2)
            .map(
              (trade) =>
                `${trade.poster?.displayName || 'Someone'} · ${formatMonthDay(trade.date)} ${formatTime(trade.start)}–${formatTime(trade.end)}`,
            )
            .join('; ')}
          . Arrange cover before the shift starts.
        </div>
      )}

      <div className="trade-stats">
        <div className="trade-stat">
          <strong>{openTrades.length}</strong>
          <span>open offers</span>
        </div>
        <div className="trade-stat">
          <strong>{atRisk.length}</strong>
          <span>under 24 hours</span>
        </div>
        <div className="trade-stat">
          <strong>{claimed.length}</strong>
          <span>picked up</span>
        </div>
      </div>

      <section className="panel trade-notifications">
        <div className="panel-head">
          <h3>
            Manager alerts {unread > 0 && <span className="tab-badge">{unread}</span>}
          </h3>
          {unread > 0 && (
            <button className="btn tiny" onClick={() => void markNotificationsRead()}>
              Mark all read
            </button>
          )}
        </div>
        {notifications.length === 0 ? (
          <p className="muted small">
            No alerts yet. Shift offers, pickups and 24-hour warnings appear here.
          </p>
        ) : (
          <ul className="trade-notification-list">
            {notifications.slice(0, 12).map((item) => (
              <li key={item.id} className={item.read ? '' : 'unread'}>
                <span className={`trade-notification-dot ${item.kind}`} aria-hidden="true" />
                <div>
                  <strong>{item.title}</strong>
                  <p>{item.body}</p>
                  <span className="muted small">{formatDateTime(item.createdAt)}</span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel">
        <div className="panel-head">
          <h3>Open offers</h3>
          <button className="btn tiny ghost" onClick={() => void load()}>
            Refresh
          </button>
        </div>
        {openTrades.length === 0 ? (
          <p className="muted small">No shifts are up for trade.</p>
        ) : (
          <div className="trade-list-manager">
            {openTrades.map((trade) => (
              <article
                className={`trade-card-manager ${trade.atRisk ? 'at-risk' : ''}`}
                key={trade.id}
              >
                <div className="trade-card-top">
                  <div>
                    <strong>{trade.poster?.name || 'Team member'}</strong>
                    <span className="muted small">
                      {' '}
                      offered {trade.label} at {trade.locationName}
                    </span>
                  </div>
                  <span className={`trade-status ${trade.atRisk ? 'risk' : 'open'}`}>
                    {trade.atRisk ? 'Under 24 h' : STATUS_LABEL[trade.status]}
                  </span>
                </div>
                <div className="trade-card-main">
                  <span className="trade-card-when">
                    {formatMonthDay(trade.date)} · {formatTime(trade.start)}–{formatTime(trade.end)}
                  </span>
                  <span>{trade.role}</span>
                  <span>{Math.max(0, Math.round(trade.hoursAway))} h away</span>
                  {trade.requires.length > 0 && <span>Certificate required</span>}
                </div>
                {trade.note && <p className="trade-card-note">“{trade.note}”</p>}
                <div className="trade-card-actions">
                  <button className="btn tiny" onClick={() => void copyLink(trade)}>
                    Copy trade link
                  </button>
                  <button
                    className="btn tiny danger-ghost"
                    disabled={busy === trade.id}
                    onClick={() => void cancelTrade(trade)}
                  >
                    Cancel
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      {claimed.length > 0 && (
        <section className="panel">
          <div className="panel-head">
            <h3>Recently picked up</h3>
            <span className="muted small">The rota already shows the new person.</span>
          </div>
          <div className="trade-list-manager">
            {claimed.map((trade) => (
              <article className="trade-card-manager" key={trade.id}>
                <div className="trade-card-top">
                  <div>
                    <strong>{trade.claimer?.name || 'Someone'}</strong>
                    <span className="muted small">
                      {' '}
                      took {trade.label} from {trade.poster?.displayName || 'a colleague'}
                    </span>
                  </div>
                  <span className="trade-status claimed">Picked up</span>
                </div>
                <div className="trade-card-main">
                  <span className="trade-card-when">
                    {formatMonthDay(trade.date)} · {formatTime(trade.start)}–{formatTime(trade.end)}
                  </span>
                  <span>{trade.locationName}</span>
                  {trade.claimedAt && <span>Confirmed {formatDateTime(trade.claimedAt)}</span>}
                </div>
              </article>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
