import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { api, clearSessionToken, saveSessionToken } from '../lib/api';
import '../auth.css';

type Mode = 'loading' | 'setup' | 'login' | 'ready' | 'error';

interface AuthStatus {
  managerExists: boolean;
  authenticated: boolean;
  manager: { id: string; name: string; email: string } | null;
}

export default function AuthGate({ children }: { children: ReactNode }) {
  const [mode, setMode] = useState<Mode>('loading');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');

  useEffect(() => {
    let cancelled = false;
    api<AuthStatus>('/api/auth/status')
      .then((status) => {
        if (cancelled) return;
        if (status.authenticated) {
          setMode('ready');
        } else {
          clearSessionToken('manager');
          setMode(status.managerExists ? 'login' : 'setup');
        }
      })
      .catch(() => {
        if (!cancelled) {
          setError('Could not reach the schedule server. Check your connection and try again.');
          setMode('error');
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleSetup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (password.length < 8) {
      setError('Use a password of at least 8 characters.');
      return;
    }
    if (password !== confirm) {
      setError('The two passwords do not match.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const result = await api<{ token?: string }>('/api/auth/setup', {
        method: 'POST',
        body: JSON.stringify({ name: name.trim(), email: email.trim(), password }),
      });
      saveSessionToken('manager', result.token);
      setMode('ready');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not create the manager account.');
    } finally {
      setBusy(false);
    }
  }

  async function handleLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const result = await api<{ token?: string }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: email.trim(), password }),
      });
      saveSessionToken('manager', result.token);
      setMode('ready');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not sign in.');
    } finally {
      setBusy(false);
    }
  }

  if (mode === 'ready') return <>{children}</>;

  if (mode === 'loading') {
    return (
      <div className="auth-page auth-page-center">
        <div className="auth-loading" role="status">
          <span className="auth-mark">SM</span>
          <span>Opening the manager desk…</span>
        </div>
      </div>
    );
  }

  if (mode === 'error') {
    return (
      <div className="auth-page auth-page-center">
        <div className="auth-card auth-card-narrow">
          <span className="auth-mark">SM</span>
          <h1>Can&apos;t reach the schedule</h1>
          <p className="auth-lede">{error}</p>
          <button className="btn primary" type="button" onClick={() => window.location.reload()}>
            Try again
          </button>
        </div>
      </div>
    );
  }

  const isSetup = mode === 'setup';

  return (
    <div className="auth-page">
      <aside className="auth-aside">
        <div className="auth-aside-top">
          <span className="auth-mark auth-mark-light">SM</span>
          <span className="auth-wordmark">ScheduleMaster</span>
        </div>
        <div className="auth-aside-copy">
          <p className="auth-eyebrow">Manager desk</p>
          <h1>The rota, covered.</h1>
          <p>
            Build the week, approve leave, print the schedule, and know who has actually opened
            it — across every hotel you run.
          </p>
        </div>
        <ul className="auth-points">
          <li>
            <strong>One source of truth</strong>
            <span>Changes save for the whole management team, not one browser.</span>
          </li>
          <li>
            <strong>Staff sign in without email</strong>
            <span>They scan the QR on the printed rota and enter the PIN you set.</span>
          </li>
          <li>
            <strong>Private by default</strong>
            <span>Staff see their own shifts and counts — not surnames or hours.</span>
          </li>
        </ul>
        <p className="auth-aside-foot">
          Staff? Scan the QR code on your printed weekly rota. You do not need this sign-in.
        </p>
      </aside>

      <main className="auth-main">
        <div className="auth-card">
          <p className="auth-eyebrow">{isSetup ? 'First run' : 'Welcome back'}</p>
          <h2>{isSetup ? 'Create your manager account' : 'Sign in to the manager desk'}</h2>
          <p className="auth-lede">
            {isSetup
              ? 'This is the account that edits schedules, approves leave and issues staff PINs. You only do this once.'
              : 'Use the email and password you set up for this schedule.'}
          </p>

          {error && (
            <div className="auth-error" role="alert">
              {error}
            </div>
          )}

          {isSetup ? (
            <form className="auth-form" onSubmit={handleSetup}>
              <label className="auth-field">
                <span>Your name</span>
                <input
                  type="text"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  autoComplete="name"
                  placeholder="e.g. Dana Whitfield"
                  required
                />
              </label>
              <label className="auth-field">
                <span>Email</span>
                <input
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  autoComplete="email"
                  placeholder="you@yourhotel.com"
                  required
                />
              </label>
              <div className="auth-field-row">
                <label className="auth-field">
                  <span>Password</span>
                  <input
                    type="password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    autoComplete="new-password"
                    placeholder="At least 8 characters"
                    minLength={8}
                    required
                  />
                </label>
                <label className="auth-field">
                  <span>Confirm password</span>
                  <input
                    type="password"
                    value={confirm}
                    onChange={(event) => setConfirm(event.target.value)}
                    autoComplete="new-password"
                    placeholder="Repeat it"
                    minLength={8}
                    required
                  />
                </label>
              </div>
              <button className="btn primary auth-submit" type="submit" disabled={busy}>
                {busy ? 'Creating…' : 'Create manager account'}
              </button>
              <p className="auth-hint">
                No email is sent. This password is only for managers; staff use the QR + PIN.
              </p>
            </form>
          ) : (
            <form className="auth-form" onSubmit={handleLogin}>
              <label className="auth-field">
                <span>Email</span>
                <input
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  autoComplete="email"
                  placeholder="you@yourhotel.com"
                  required
                />
              </label>
              <label className="auth-field">
                <span>Password</span>
                <input
                  type="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  autoComplete="current-password"
                  placeholder="Your manager password"
                  required
                />
              </label>
              <button className="btn primary auth-submit" type="submit" disabled={busy}>
                {busy ? 'Signing in…' : 'Sign in'}
              </button>
            </form>
          )}
        </div>
        <p className="auth-legal">
          Keep the manager password private. Staff access is managed under the{' '}
          <strong>Access</strong> tab after sign-in.
        </p>
      </main>
    </div>
  );
}
