export class ApiError extends Error {
  status: number;
  data: unknown;

  constructor(status: number, message: string, data?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

export type SessionRole = 'manager' | 'staff';

const TOKEN_KEYS: Record<SessionRole, string> = {
  manager: 'schedulemaster.managerToken',
  staff: 'schedulemaster.staffToken',
};

/**
 * Some embedded previews block the session cookie. Keeping the token here lets
 * the app authenticate with an Authorization header instead, and the cookie is
 * still used when it is available.
 */
export function saveSessionToken(role: SessionRole, token?: string | null) {
  if (!token) return;
  try {
    localStorage.setItem(TOKEN_KEYS[role], token);
  } catch {
    // Private modes can block storage; the cookie still handles those browsers.
  }
}

export function clearSessionToken(role: SessionRole) {
  try {
    localStorage.removeItem(TOKEN_KEYS[role]);
  } catch {
    // Nothing to clear.
  }
}

function tokenFor(path: string): string {
  const role: SessionRole = path.startsWith('/api/staff') ? 'staff' : 'manager';
  try {
    return localStorage.getItem(TOKEN_KEYS[role]) || '';
  } catch {
    return '';
  }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const storedToken = tokenFor(path);
  if (storedToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${storedToken}`);
  }
  const res = await fetch(path, { ...init, headers, credentials: 'same-origin' });
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (!res.ok) {
    const message =
      data && typeof data === 'object' && 'error' in data
        ? String((data as { error: unknown }).error)
        : `Request failed (${res.status})`;
    throw new ApiError(res.status, message, data);
  }
  return data as T;
}

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(`${value}T12:00:00`);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function shortDisplayName(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'Team member';
  if (parts.length === 1) return parts[0];
  return `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.`;
}
