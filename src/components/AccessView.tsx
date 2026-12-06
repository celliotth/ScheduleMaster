import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { api } from '../lib/api';
import { formatDate, formatDateTime } from '../lib/api';
import type {
  AccessPayload,
  AccessSettings,
  AccessStaffRow,
  AccessStatus,
  CycleInfo,
  GeneratedPin,
} from '../lib/accessTypes';
import { formatWeek, toISODate } from '../lib/time';
import '../access.css';

interface Props {
  weekStart: string;
}

type Notice = { kind: 'info' | 'error'; text: string };

const STATUS_LABEL: Record<AccessStatus, string> = {
  viewed: 'Viewed',
  'not-viewed': 'Not yet',
  'on-leave': 'On leave',
  inactive: 'Inactive',
  'not-scheduled': 'Not scheduled',
};

const STATUS_ORDER: Record<AccessStatus, number> = {
  'not-viewed': 0,
  viewed: 1,
  'on-leave': 2,
  'not-scheduled': 3,
  inactive: 4,
};

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

async function copyText(value: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(value);
    return;
  } catch {
    const area = document.createElement('textarea');
    area.value = value;
    area.setAttribute('readonly', 'true');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    document.execCommand('copy');
    document.body.removeChild(area);
  }
}

export default function AccessView({ weekStart }: Props) {
  const [data, setData] = useState<AccessPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busyId, setBusyId] = useState('');
  const [generating, setGenerating] = useState(false);
  const [generatedPins, setGeneratedPins] = useState<GeneratedPin[]>([]);
  const [copied, setCopied] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [pinEdit, setPinEdit] = useState<{ employeeId: string; value: string } | null>(null);
  const [termDates, setTermDates] = useState<Record<string, string>>({});
  const autoDone = useRef(false);
  const [pinError, setPinError] = useState('');
  const [savedPinFor, setSavedPinFor] = useState('');

  const load = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      setError('');
      try {
        const payload = await api<AccessPayload>(
          `/api/access?week=${encodeURIComponent(weekStart)}`,
        );
        setData(payload);
        // Auto-set access-until to the employee's term date when present.
        if (!autoDone.current) {
          autoDone.current = true;
          try {
            const state = await api<any>('/api/state');
            const map: Record<string, string> = {};
            for (const emp of state?.employees || []) {
              if (emp.terminationDate) map[emp.id] = emp.terminationDate;
            }
            setTermDates(map);
            let changed = false;
            for (const row of payload.staff) {
              const td = map[row.employeeId];
              if (td && (!row.accessUntil || row.accessUntil > td)) {
                await api(`/api/access/employee/${row.employeeId}/extend`, {
                  method: 'POST',
                  body: JSON.stringify({ until: td }),
                });
                changed = true;
              }
            }
            if (changed) {
              const payload2 = await api<AccessPayload>(
                `/api/access?week=${encodeURIComponent(weekStart)}`,
              );
              setData(payload2);
            }
          } catch {
            // ignore
          }
        }
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Could not load staff access.');
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [weekStart],
  );

  useEffect(() => {
    autoDone.current = false;
    void load();
  }, [load]);

  const sortedStaff = useMemo(() => {
    if (!data) return [];
    return [...data.staff].sort((a, b) => {
      if (STATUS_ORDER[a.status] !== STATUS_ORDER[b.status]) {
        return STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
      }
      return a.name.localeCompare(b.name);
    });
  }, [data]);

  const checkinRows = useMemo(
    () =>
      sortedStaff.filter((row) => showAll || row.scheduledDays > 0 || row.onLeave),
    [showAll, sortedStaff],
  );

  const needsNudge = data
    ? data.staff.filter((row) => row.status === 'not-viewed').length
    : 0;
  const missingPins = data ? data.staff.filter((row) => row.active && !row.pinSet).length : 0;
  const today = toISODate(new Date());

  function showNotice(kind: Notice['kind'], text: string) {
    setNotice({ kind, text });
  }

  async function handleCopy(value: string) {
    await copyText(value);
    setCopied(value);
    window.setTimeout(() => setCopied(''), 2000);
  }

  async function generatePins() {
    setGenerating(true);
    setNotice(null);
    try {
      const result = await api<{ pins: GeneratedPin[] }>('/api/access/pins', { method: 'POST' });
      setGeneratedPins(result.pins);
      if (result.pins.length === 0) {
        showNotice('info', 'Every active staff member already has a PIN.');
      } else {
        showNotice(
          'info',
          `${result.pins.length} PIN${result.pins.length === 1 ? '' : 's'} created. Hand each person their own slip.`,
        );
      }
      await load(true);
    } catch (cause) {
      showNotice('error', cause instanceof Error ? cause.message : 'Could not create PINs.');
    } finally {
      setGenerating(false);
    }
  }

  function beginPinEdit(row: AccessStaffRow) {
    setPinEdit({ employeeId: row.employeeId, value: '' });
    setPinError('');
    setSavedPinFor('');
    setNotice(null);
  }

  async function savePin(row: AccessStaffRow) {
    const value = pinEdit?.employeeId === row.employeeId ? pinEdit.value.trim() : '';
    if (!/^\d{4,8}$/.test(value)) {
      setPinError('Use 4 to 8 digits — usually the time-clock employee number.');
      return;
    }
    setBusyId(row.employeeId);
    setPinError('');
    setNotice(null);
    try {
      await api<GeneratedPin>(`/api/access/employee/${row.employeeId}/pin`, {
        method: 'POST',
        body: JSON.stringify({ pin: value }),
      });
      setPinEdit(null);
      setSavedPinFor(row.employeeId);
      window.setTimeout(() => setSavedPinFor(''), 4000);
      await load(true);
    } catch (cause) {
      setPinError(cause instanceof Error ? cause.message : 'Could not save that PIN.');
    } finally {
      setBusyId('');
    }
  }

  async function toggleActive(row: AccessStaffRow) {
    setBusyId(row.employeeId);
    setNotice(null);
    try {
      await api(`/api/access/employee/${row.employeeId}/active`, {
        method: 'POST',
        body: JSON.stringify({ active: !row.active }),
      });
      showNotice(
        'info',
        row.active
          ? `${row.displayName} can no longer sign in. Their PIN is kept but switched off.`
          : `${row.displayName} can sign in again with their PIN.`,
      );
      await load(true);
    } catch (cause) {
      showNotice('error', cause instanceof Error ? cause.message : 'Could not change access.');
    } finally {
      setBusyId('');
    }
  }

  async function signOut(row: AccessStaffRow) {
    setBusyId(row.employeeId);
    setNotice(null);
    try {
      await api(`/api/access/employee/${row.employeeId}/revoke`, { method: 'POST' });
      showNotice('info', `Signed ${row.displayName} out on every device.`);
      await load(true);
    } catch (cause) {
      showNotice('error', cause instanceof Error ? cause.message : 'Could not sign them out.');
    } finally {
      setBusyId('');
    }
  }

  async function extendAccess(row: AccessStaffRow, until: string) {
    if (!until) return;
    setBusyId(row.employeeId);
    setNotice(null);
    try {
      await api(`/api/access/employee/${row.employeeId}/extend`, {
        method: 'POST',
        body: JSON.stringify({ until }),
      });
      showNotice('info', `${row.displayName}'s access now runs to ${formatDate(until)}.`);
      await load(true);
    } catch (cause) {
      showNotice('error', cause instanceof Error ? cause.message : 'Could not extend access.');
    } finally {
      setBusyId('');
    }
  }

  async function rotate(cycle: CycleInfo) {
    const ok = window.confirm(
      `Create a new sign-in code for ${cycle.locationName}? The old printed code stops working and anyone signed in at that hotel is signed out.`,
    );
    if (!ok) return;
    setBusyId(cycle.locationId);
    setNotice(null);
    try {
      const result = await api<{ cycle: CycleInfo }>('/api/access/cycle', {
        method: 'POST',
        body: JSON.stringify({ locationId: cycle.locationId }),
      });
      setData((current) =>
        current
          ? {
              ...current,
              cycles: current.cycles.map((item) =>
                item.locationId === result.cycle.locationId ? result.cycle : item,
              ),
            }
          : current,
      );
      showNotice(
        'info',
        `New code for ${cycle.locationName}. Print the rota again so staff can scan it.`,
      );
      await load(true);
    } catch (cause) {
      showNotice('error', cause instanceof Error ? cause.message : 'Could not rotate that code.');
    } finally {
      setBusyId('');
    }
  }

  async function updateSettings(patch: Partial<AccessSettings>) {
    if (!data) return;
    setSavingSettings(true);
    setNotice(null);
    try {
      const next = { ...data.settings, ...patch };
      const result = await api<{ settings: AccessSettings }>('/api/access/settings', {
        method: 'PUT',
        body: JSON.stringify(next),
      });
      setData((current) => (current ? { ...current, settings: result.settings } : current));
      showNotice('info', 'Staff view settings saved.');
    } catch (cause) {
      showNotice('error', cause instanceof Error ? cause.message : 'Could not save that setting.');
    } finally {
      setSavingSettings(false);
    }
  }

  function hotelsFor(employeeId: string): string {
    const row = data?.staff.find((item) => item.employeeId === employeeId);
    return row ? row.locations.map((location) => location.name).join(' · ') : '';
  }

  function printSlips(pins: GeneratedPin[]) {
    if (!pins.length) return;
    const printable = window.open('', '_blank', 'width=720,height=900');
    if (!printable) {
      showNotice('error', 'Allow pop-ups to print the PIN slips.');
      return;
    }
    const slips = pins
      .map((pin) => {
        const hotels = hotelsFor(pin.employeeId);
        return `<section class="slip">
          <div class="brand">Staff sign-in PIN</div>
          <h1>${escapeHtml(pin.name)}</h1>
          ${hotels ? `<p class="hotels">${escapeHtml(hotels)}</p>` : ''}
          <div class="pin">${escapeHtml(pin.pin)}</div>
          ${pin.accessUntil ? `<p class="until">Access until ${escapeHtml(formatDate(pin.accessUntil))}</p>` : ''}
          <ol>
            <li>Scan the QR code on the printed weekly rota.</li>
            <li>Choose your name, then enter this PIN — usually your employee number.</li>
            <li>Keep this slip private — do not share your PIN.</li>
          </ol>
          <p class="foot">If your PIN stops working, ask your manager for a new one.</p>
        </section>`;
      })
      .join('');
    printable.document.write(`<!doctype html>
      <html>
        <head>
          <meta charset="utf-8" />
          <title>Staff sign-in PINs</title>
          <style>
            * { box-sizing: border-box; }
            body { font-family: 'Inter Tight', 'Helvetica Neue', Arial, sans-serif; color: #111; margin: 0; padding: 18px; background: #fff; }
            .sheet { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
            .slip { border: 1px solid #111; border-top: 3px solid #ff4800; padding: 18px 20px; break-inside: avoid; min-height: 250px; }
            .brand { font-size: 9px; letter-spacing: .18em; text-transform: uppercase; font-weight: 600; color: #ff4800; }
            h1 { font-size: 24px; font-weight: 600; letter-spacing: -.03em; margin: 10px 0 2px; }
            .hotels { font-size: 10px; letter-spacing: .06em; text-transform: uppercase; color: #666; margin: 0 0 10px; }
            .until { font-size: 11px; font-weight: 600; margin: 0 0 6px; }
            .pin { font-family: 'SFMono-Regular', Consolas, monospace; font-size: 36px; letter-spacing: .16em; font-weight: 700; margin: 14px 0; padding: 8px 10px; background: #f4f4f4; border: 1px solid #e4e4e4; text-align: center; }
            ol { margin: 10px 0 8px; padding-left: 18px; font-size: 11px; line-height: 1.55; }
            .foot { font-size: 9px; color: #666; border-top: 1px solid #e4e4e4; padding-top: 7px; margin: 8px 0 0; }
            @media print {
              body { padding: 0; }
              .slip { border-color: #555; }
            }
          </style>
        </head>
        <body><div class="sheet">${slips}</div></body>
      </html>`);
    printable.document.close();
    printable.focus();
    window.setTimeout(() => printable.print(), 150);
  }

  if (loading && !data) {
    return <div className="access-view access-loading">Loading staff access…</div>;
  }

  if (!data) {
    return (
      <div className="access-view">
        <div className="banner warn">{error || 'Could not load staff access.'}</div>
        <button className="btn" onClick={() => void load()}>
          Try again
        </button>
      </div>
    );
  }

  return (
    <div className="access-view">
      <div className="section-head">
        <div>
          <h2>Staff access</h2>
          <p className="muted">
            Staff scan the QR code on the printed rota, choose their name and enter the PIN you
            set — usually their employee number. Codes last 14 days. Staff only see current and
            upcoming published weeks, and never full surnames, emails, hours or leave reasons.
          </p>
        </div>
        <div className="access-head-actions">
          <button className="btn" onClick={() => void load()} disabled={loading}>
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </div>

      {notice && (
        <div className={`banner ${notice.kind === 'error' ? 'warn' : 'info'} access-notice`}>
          <span>{notice.text}</span>
          <button
            className="access-notice-close"
            aria-label="Dismiss message"
            onClick={() => setNotice(null)}
          >
            ×
          </button>
        </div>
      )}

      {error && !notice && <div className="banner warn">{error}</div>}

      {!data.ready && (
        <div className="banner warn">
          Add your hotels and team first. Once the rota has people and shifts, come back here to
          issue PINs and print the QR code.
        </div>
      )}

      {data.ready && data.published === false && (
        <div className="banner info">
          This week isn&apos;t published yet. Staff can&apos;t open it, so check-ins stay empty until
          you approve and publish it on the Schedule tab.
        </div>
      )}

      {missingPins > 0 && (
        <div className="access-callout">
          <div>
            <strong>
              {missingPins} active staff member{missingPins === 1 ? '' : 's'} can&apos;t sign in yet.
            </strong>
            <p>
              Give each person a PIN of 4–8 digits — typically the employee number they punch in
              with. Generated PINs work too. You&apos;ll see them once, then hand them out on the
              printed slips.
            </p>
          </div>
          <button className="btn primary" onClick={() => void generatePins()} disabled={generating}>
            {generating ? 'Creating…' : 'Generate missing PINs'}
          </button>
        </div>
      )}

      {generatedPins.length > 0 && (
        <section className="panel access-pins-panel">
          <div className="access-pins-head">
            <div>
              <h3>{generatedPins.length === 1 ? 'New PIN' : 'New staff PINs'}</h3>
              <p className="muted small">
                Copy or print these now — the schedule stores only a hash, so they can&apos;t be
                looked up later. Keep them off the notice board.
              </p>
            </div>
            <div className="access-pins-actions">
              <button className="btn tiny primary" onClick={() => printSlips(generatedPins)}>
                Print PIN slips
              </button>
              <button className="btn tiny ghost" onClick={() => setGeneratedPins([])}>
                Done
              </button>
            </div>
          </div>
          <div className="access-pin-list">
            {generatedPins.map((pin) => (
              <div className="access-pin-row" key={pin.employeeId}>
                <div>
                  <strong>{pin.name}</strong>
                  <span className="muted small">{hotelsFor(pin.employeeId)}</span>
                </div>
                <code className="access-pin-code">{pin.pin}</code>
                <button className="btn tiny" onClick={() => void handleCopy(pin.pin)}>
                  {copied === pin.pin ? 'Copied' : 'Copy'}
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="access-section">
        <div className="access-section-head">
          <div>
            <h3>Sign-in codes for each hotel</h3>
            <p className="muted small">
              Print the rota with the current code. A code works for 14 days, then staff scan the
              next printed one.
            </p>
          </div>
        </div>
        <div className="access-code-grid">
          {data.cycles.map((cycle) => {
            const url = `${window.location.origin}/s/${cycle.token}`;
            return (
              <article className="access-code-card" key={cycle.locationId}>
                <div className="access-code-qr">
                  <QRCodeSVG
                    value={url}
                    size={148}
                    level="M"
                    bgColor="#ffffff"
                    fgColor="#1d2b2c"
                    marginSize={2}
                  />
                </div>
                <div className="access-code-info">
                  <div className="access-code-title">
                    <span className="loc-dot" style={{ background: cycle.color }} />
                    {cycle.locationName}
                  </div>
                  <div className="access-code-expiry">
                    Valid until <strong>{formatDate(cycle.endsAt.slice(0, 10))}</strong>
                  </div>
                  <code className="access-url">{url}</code>
                  <div className="access-code-actions">
                    <button className="btn tiny" onClick={() => void handleCopy(url)}>
                      {copied === url ? 'Copied' : 'Copy link'}
                    </button>
                    <button
                      className="btn tiny ghost"
                      onClick={() => void rotate(cycle)}
                      disabled={busyId === cycle.locationId}
                    >
                      New code
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      </section>

      <section className="access-section">
        <div className="access-section-head">
          <div>
            <h3>This week&apos;s check-ins</h3>
            <p className="muted small">
              Who has opened the rota for {formatWeek(data.weekStart)}. Scanning and entering a PIN
              records it automatically.
            </p>
          </div>
          <div className="access-nudge">
            <span className={needsNudge > 0 ? 'access-nudge-count warn' : 'access-nudge-count'}>
              {needsNudge}
            </span>
            <span className="muted small">
              still to open it
              <br />
              (leave excluded)
            </span>
          </div>
        </div>

        <div className="access-table-toolbar">
          <label className="access-check">
            <input
              type="checkbox"
              checked={showAll}
              onChange={(event) => setShowAll(event.target.checked)}
            />
            Show all staff, including people not scheduled this week
          </label>
        </div>

        <div className="access-table-wrap">
          <table className="access-table">
            <thead>
              <tr>
                <th>Team member</th>
                <th>Days</th>
                <th>Status</th>
                <th>Last opened</th>
                <th>Confirmed</th>
              </tr>
            </thead>
            <tbody>
              {checkinRows.length === 0 && (
                <tr>
                  <td colSpan={5} className="access-empty">
                    Nobody is scheduled this week yet. Publish the rota, then check back.
                  </td>
                </tr>
              )}
              {checkinRows.map((row) => (
                <tr key={`checkin-${row.employeeId}`}>
                  <td>
                    <div className="access-name">{row.name}</div>
                    <div className="access-sub">
                      {row.locations.map((location) => location.name).join(' · ') || '—'}
                    </div>
                  </td>
                  <td className="access-num">{row.scheduledDays || '—'}</td>
                  <td>
                    <span className={`access-status access-status-${row.status}`}>
                      {STATUS_LABEL[row.status]}
                    </span>
                  </td>
                  <td className="access-muted-cell">{formatDateTime(row.lastSeen)}</td>
                  <td className="access-muted-cell">{row.acknowledged ? 'Yes' : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="access-section">
        <div className="access-section-head">
          <div>
            <h3>Staff accounts</h3>
            <p className="muted small">
              PINs are stored hashed. Set each person&apos;s PIN to the number they use on the time
              clock, or any 4–8 digits. Changing one signs them out everywhere; use that when
              someone leaves or a PIN has been shared. When you set a PIN, or someone first signs
              in with the printed code, Access until fills in with that code&apos;s expiry date.
              Change the date any time to shorten or extend access.
            </p>
          </div>
        </div>

        <div className="access-table-wrap">
          <table className="access-table access-accounts-table">
            <thead>
              <tr>
                <th>Team member</th>
                <th>PIN</th>
                <th>Active</th>
                <th>Last opened</th>
                <th>Access until</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {sortedStaff.map((row) => (
                <tr key={row.employeeId} className={row.active ? '' : 'access-row-off'}>
                  <td>
                    <div className="access-name">{row.name}</div>
                    <div className="access-sub">
                      {row.locations.map((location) => location.name).join(' · ') || 'No hotel'}
                      {row.sessions > 0 ? ` · ${row.sessions} device${row.sessions === 1 ? '' : 's'}` : ''}
                    </div>
                  </td>
                  <td>
                    {pinEdit?.employeeId === row.employeeId ? (
                      <div className="access-pin-edit-wrap">
                        <form
                          className="access-pin-edit"
                          onSubmit={(event) => {
                            event.preventDefault();
                            void savePin(row);
                          }}
                        >
                        <input
                          className="access-pin-input"
                          inputMode="numeric"
                          pattern="[0-9]*"
                          maxLength={8}
                          autoComplete="off"
                          autoFocus
                          placeholder="4–8 digits"
                          title="Usually the employee's time-clock number"
                          aria-label={`New PIN for ${row.name}`}
                          value={pinEdit.value}
                          disabled={busyId === row.employeeId}
                          onChange={(event) => {
                            setPinError('');
                            setPinEdit({
                              employeeId: row.employeeId,
                              value: event.target.value.replace(/\D/g, '').slice(0, 8),
                            });
                          }}
                          onKeyDown={(event) => {
                            if (event.key === 'Escape') setPinEdit(null);
                          }}
                        />
                        <button
                          className="btn tiny primary"
                          type="submit"
                          disabled={
                            busyId === row.employeeId || !/^\d{4,8}$/.test(pinEdit.value)
                          }
                        >
                          Save
                        </button>
                        </form>
                        {pinError && (
                          <span className="access-pin-error" role="alert">
                            {pinError}
                          </span>
                        )}
                      </div>
                    ) : (
                      <span className={row.pinSet ? 'access-pin set' : 'access-pin unset'}>
                        {row.pinSet ? 'Set' : 'Not set'}
                      </span>
                    )}
                  </td>
                  <td>
                    <label className="access-switch">
                      <input
                        type="checkbox"
                        checked={row.active}
                        disabled={busyId === row.employeeId}
                        onChange={() => void toggleActive(row)}
                      />
                      <span>{row.active ? 'On' : 'Off'}</span>
                    </label>
                  </td>
                  <td className="access-muted-cell">{formatDateTime(row.lastSeen)}</td>
                  <td>
                    <input
                      className="access-date"
                      type="date"
                      min={today}
                      value={row.accessUntil || termDates[row.employeeId] || ''}
                      disabled={busyId === row.employeeId}
                      aria-label={`Access until for ${row.name}`}
                      onChange={(event) => void extendAccess(row, event.target.value)}
                    />
                  </td>
                  <td>
                    <div className="access-row-actions">
                      {savedPinFor === row.employeeId && (
                        <span className="access-pin-saved">Saved</span>
                      )}
                      {pinEdit?.employeeId === row.employeeId ? (
                        <button
                          className="btn tiny ghost"
                          disabled={busyId === row.employeeId}
                          onClick={() => setPinEdit(null)}
                        >
                          Cancel
                        </button>
                      ) : (
                        <button
                          className="btn tiny"
                          disabled={busyId === row.employeeId}
                          onClick={() => beginPinEdit(row)}
                        >
                          {row.pinSet ? 'Change PIN' : 'Set PIN'}
                        </button>
                      )}
                      <button
                        className="btn tiny ghost"
                        disabled={busyId === row.employeeId || row.sessions === 0}
                        onClick={() => void signOut(row)}
                      >
                        Sign out
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="panel access-settings">
        <div className="access-section-head">
          <div>
            <h3>What staff can see</h3>
            <p className="muted small">
              The safest default is counts only: staff see their own shifts and how many colleagues
              are on, without names. Managers always see the full rota.
            </p>
          </div>
          {savingSettings && <span className="muted small">Saving…</span>}
        </div>

        <div className="access-settings-grid">
          <label className="field">
            <span>Team visibility on the staff view</span>
            <select
              value={data.settings.teamVisibility}
              disabled={savingSettings}
              onChange={(event) =>
                void updateSettings({
                  teamVisibility: event.target.value as AccessSettings['teamVisibility'],
                })
              }
            >
              <option value="counts">Counts only — no names</option>
              <option value="names">First name + last initial</option>
              <option value="own">My shifts only</option>
            </select>
          </label>

          <label className="access-check access-check-block">
            <input
              type="checkbox"
              checked={data.settings.requireAck}
              disabled={savingSettings}
              onChange={(event) => void updateSettings({ requireAck: event.target.checked })}
            />
            Ask staff to confirm they&apos;ve seen the rota
          </label>
        </div>

        <p className="muted small access-settings-foot">
          Current week {formatWeek(data.weekStart)} ·{' '}
          {data.staff.filter((row) => row.active).length} active staff ·{' '}
          {data.staff.filter((row) => row.pinSet).length} with a PIN
        </p>
      </section>
    </div>
  );
}
