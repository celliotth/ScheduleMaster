import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, formatDateTime, saveSessionToken } from '../lib/api';

interface ManagerAccount {
  id: string;
  name: string;
  email: string;
  active: boolean;
  locationIds: string[];
  locationNames: string[];
  isYou: boolean;
  lastSeen: string | null;
}

interface ManagersPayload {
  managers: ManagerAccount[];
  locations: { id: string; name: string; color: string }[];
}

function messageOf(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return 'Something went wrong.';
}

export default function ManagerAccounts() {
  const [managers, setManagers] = useState<ManagerAccount[]>([]);
  const [locations, setLocations] = useState<ManagersPayload['locations']>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [formOpen, setFormOpen] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [locationIds, setLocationIds] = useState<string[]>([]);

  const load = useCallback(async () => {
    try {
      const result = await api<ManagersPayload>('/api/managers');
      setManagers(result.managers);
      setLocations(result.locations);
      setError('');
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function addManager(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy('add');
    setError('');
    setNotice('');
    try {
      await api('/api/managers', {
        method: 'POST',
        body: JSON.stringify({ name, email, password, locationIds }),
      });
      setNotice(`Account created for ${name.trim()}. Share the email and password with them privately.`);
      setName('');
      setEmail('');
      setPassword('');
      setLocationIds([]);
      setFormOpen(false);
      await load();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy('');
    }
  }

  async function setActive(manager: ManagerAccount, active: boolean) {
    setBusy(manager.id);
    setError('');
    setNotice('');
    try {
      await api(`/api/managers/${encodeURIComponent(manager.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ active }),
      });
      setNotice(`${manager.name}'s account is now ${active ? 'active' : 'turned off'}.`);
      await load();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy('');
    }
  }

  async function resetPassword(manager: ManagerAccount) {
    const next = window.prompt(`New password for ${manager.name} (at least 8 characters):`);
    if (!next) return;
    setBusy(manager.id);
    setError('');
    setNotice('');
    try {
      const result = await api<{ token?: string }>(`/api/managers/${encodeURIComponent(manager.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ password: next }),
      });
      if (result.token) saveSessionToken('manager', result.token);
      setNotice(`Password updated for ${manager.name}. Share it privately.`);
      await load();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy('');
    }
  }

  if (loading) {
    return (
      <section className="panel manager-accounts">
        <p className="muted small">Loading manager accounts…</p>
      </section>
    );
  }

  return (
    <section className="panel manager-accounts">
      <div className="panel-head">
        <div>
          <h3>Manager sign-in accounts</h3>
          <p className="muted small">
            More than one person can run the desk. Each manager signs in with their own email and
            password, sees the same rota, and every change is recorded in the activity log.
          </p>
        </div>
        <button className="btn tiny primary" onClick={() => setFormOpen((open) => !open)}>
          {formOpen ? 'Close' : '+ Add manager'}
        </button>
      </div>

      {error && <div className="banner warn">{error}</div>}
      {notice && <div className="banner info">{notice}</div>}

      {formOpen && (
        <form className="manager-add-form" onSubmit={addManager}>
          <label className="field inline">
            <span>Name</span>
            <input value={name} onChange={(event) => setName(event.target.value)} required />
          </label>
          <label className="field inline">
            <span>Email</span>
            <input
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
            />
          </label>
          <label className="field inline">
            <span>Password to share</span>
            <input
              type="text"
              minLength={8}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="At least 8 characters"
              required
            />
          </label>
          <div className="manager-locations">
            <span className="mini-label">Hotels</span>
            {locations.map((location) => {
              const on = locationIds.includes(location.id);
              return (
                <label key={location.id} className={`loc-check ${on ? 'on' : ''}`}>
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={() =>
                      setLocationIds((current) =>
                        current.includes(location.id)
                          ? current.filter((id) => id !== location.id)
                          : [...current, location.id],
                      )
                    }
                  />
                  {location.name}
                </label>
              );
            })}
            <span className="muted small">Leave all unticked to give access to every hotel.</span>
          </div>
          <p className="muted small">
            No email is sent. Create the account here and pass the password on in person.
          </p>
          <button className="btn primary" type="submit" disabled={busy === 'add'}>
            {busy === 'add' ? 'Creating…' : 'Create manager account'}
          </button>
        </form>
      )}

      <div className="manager-list">
        {managers.map((manager) => (
          <div className={`manager-row ${manager.active ? '' : 'is-off'}`} key={manager.id}>
            <div className="manager-row-main">
              <strong>
                {manager.name}
                {manager.isYou && <span className="manager-you">You</span>}
              </strong>
              <span className="muted small">{manager.email}</span>
              <div className="manager-location-tags">
                {(manager.locationNames.length ? manager.locationNames : ['All hotels']).map(
                  (locationName) => (
                    <span className="manager-location-tag" key={locationName}>
                      {locationName}
                    </span>
                  ),
                )}
              </div>
            </div>
            <div className="manager-row-meta">
              <span className={`manager-state ${manager.active ? 'on' : 'off'}`}>
                {manager.active ? 'Active' : 'Turned off'}
              </span>
              <span className="muted small">
                {manager.lastSeen ? `Last seen ${formatDateTime(manager.lastSeen)}` : 'Not signed in yet'}
              </span>
            </div>
            <div className="manager-row-actions">
              <button
                className="btn tiny ghost"
                onClick={() => void resetPassword(manager)}
                disabled={busy === manager.id}
              >
                New password
              </button>
              {!manager.isYou && (
                <button
                  className={`btn tiny ${manager.active ? 'danger-ghost' : ''}`}
                  onClick={() => void setActive(manager, !manager.active)}
                  disabled={busy === manager.id}
                >
                  {manager.active ? 'Turn off' : 'Reactivate'}
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
