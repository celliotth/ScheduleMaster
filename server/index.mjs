import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const dataFile = process.env.DATA_FILE || path.join(__dirname, 'data.sqlite');
const port = Number(process.env.PORT || 8787);
const staffSessionDays = 7;
const managerSessionDays = 30;
const cycleDays = 14;

fs.mkdirSync(path.dirname(dataFile), { recursive: true });

const db = new DatabaseSync(dataFile);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS managers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    revoked_at TEXT,
    user_agent TEXT
  );

  CREATE TABLE IF NOT EXISTS app_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    json TEXT NOT NULL,
    revision INTEGER NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS staff_access (
    employee_id TEXT PRIMARY KEY,
    pin_hash TEXT,
    pin_salt TEXT,
    pin_set_at TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    access_until TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS access_cycles (
    id TEXT PRIMARY KEY,
    location_id TEXT NOT NULL,
    token TEXT NOT NULL UNIQUE,
    starts_at TEXT NOT NULL,
    ends_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    revoked_at TEXT
  );

  CREATE TABLE IF NOT EXISTS checkins (
    employee_id TEXT NOT NULL,
    week_start TEXT NOT NULL,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    PRIMARY KEY (employee_id, week_start)
  );

  CREATE TABLE IF NOT EXISTS acknowledgements (
    employee_id TEXT NOT NULL,
    week_start TEXT NOT NULL,
    at TEXT NOT NULL,
    PRIMARY KEY (employee_id, week_start)
  );

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS trades (
    id TEXT PRIMARY KEY,
    token TEXT NOT NULL UNIQUE,
    assignment_id TEXT NOT NULL,
    week_start TEXT NOT NULL,
    employee_id TEXT NOT NULL,
    location_id TEXT NOT NULL,
    date TEXT NOT NULL,
    start TEXT NOT NULL,
    end TEXT NOT NULL,
    role TEXT NOT NULL,
    template_id TEXT NOT NULL,
    label TEXT,
    note TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    claimed_by TEXT,
    claimed_at TEXT,
    cancelled_at TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    trade_id TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS notification_reads (
    manager_id TEXT NOT NULL,
    notification_id TEXT NOT NULL,
    at TEXT NOT NULL,
    PRIMARY KEY (manager_id, notification_id)
  );

  CREATE TABLE IF NOT EXISTS audit_log (
    id TEXT PRIMARY KEY,
    at TEXT NOT NULL,
    actor TEXT NOT NULL,
    actor_role TEXT NOT NULL,
    action TEXT NOT NULL,
    summary TEXT NOT NULL,
    week_start TEXT,
    detail TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_sessions_subject ON sessions(role, subject_id);
  CREATE INDEX IF NOT EXISTS idx_cycles_location ON access_cycles(location_id, revoked_at);
  CREATE INDEX IF NOT EXISTS idx_trades_status ON trades(status, date);
  CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_log(at);
`);

function ensureColumn(table, column, ddl) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some((item) => item.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
}

ensureColumn('managers', 'active', 'active INTEGER NOT NULL DEFAULT 1');
ensureColumn('managers', 'location_ids', 'location_ids TEXT');
ensureColumn('audit_log', 'actor_id', 'actor_id TEXT');
ensureColumn('audit_log', 'location_ids', 'location_ids TEXT');

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(express.json({ limit: '8mb' }));
app.use((req, res, next) => {
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
  next();
});

// Sign-in cookies are SameSite=None on https (for embedded previews), so a
// different website could otherwise make a signed-in browser send changes here.
// Browsers always send Origin on such requests: refuse ones from another site.
app.use((req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || !req.path.startsWith('/api/')) return next();
  const origin = req.headers.origin;
  if (!origin) return next();
  let originHost = '';
  try {
    originHost = new URL(origin).host;
  } catch {
    originHost = '';
  }
  const hosts = [req.headers.host, ...String(req.headers['x-forwarded-host'] || '').split(',')]
    .map((host) => String(host || '').trim())
    .filter(Boolean);
  if (originHost && hosts.includes(originHost)) return next();
  return res.status(403).json({ error: 'That request came from another website and was blocked.' });
});

/* ------------------------------------------------------------------ */
/* small helpers                                                       */
/* ------------------------------------------------------------------ */

const nowIso = () => new Date().toISOString();

function uid(prefix) {
  return `${prefix}-${crypto.randomBytes(9).toString('base64url')}`;
}

function dateOnly(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

// The hotel's calendar day, in the server's local time zone (set TZ to the
// hotel's zone when hosting elsewhere). UTC would roll over to "tomorrow" in
// the evening for US hotels.
function todayIso() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function addDays(date, days) {
  const d = new Date(`${date}T12:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** One hotel's status for a week; older saves only have the overall status. */
function hotelStatus(plan, locationId) {
  if (!plan) return 'draft';
  return plan.locationStatus?.[locationId]?.status ?? plan.status;
}

function hotelPublished(plan, locationId) {
  return hotelStatus(plan, locationId) === 'published';
}

/** 0 = Sunday (the app's default), 1 = Monday: the hotel's own rota week. */
function weekStartsOnOf(state) {
  return state?.locations?.[0]?.weekStartsOn === 1 ? 1 : 0;
}

/** Start of the rota week holding `date`. Must match the manager app's keys. */
function startOfWeek(date, weekStartsOn = 0) {
  const d = new Date(`${date}T12:00:00.000Z`);
  const shift = (d.getUTCDay() - weekStartsOn + 7) % 7;
  d.setUTCDate(d.getUTCDate() - shift);
  return d.toISOString().slice(0, 10);
}

function addDaysFromNow(days) {
  return new Date(Date.now() + days * 86400000).toISOString();
}

function endOfDatePlusDays(date, days) {
  const d = new Date(`${date}T23:59:59.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString();
}

function normaliseWeek(value, state) {
  const weekStartsOn = weekStartsOnOf(state);
  return startOfWeek(dateOnly(value) ? value : todayIso(), weekStartsOn);
}

function displayName(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'Team member';
  if (parts.length === 1) return parts[0];
  return `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.`;
}

function firstName(name) {
  return String(name || '').trim().split(/\s+/)[0] || 'there';
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function hashSecret(secret) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(secret), salt, 32).toString('hex');
  return { hash, salt };
}

function verifySecret(secret, hash, salt) {
  if (!hash || !salt) return false;
  const known = Buffer.from(hash, 'hex');
  const test = crypto.scryptSync(String(secret), salt, 32);
  return known.length === test.length && crypto.timingSafeEqual(known, test);
}

function randomToken() {
  return crypto.randomBytes(24).toString('base64url');
}

function randomPin() {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
}

function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie;
  if (!header) return out;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (key) out[key] = decodeURIComponent(value);
  }
  return out;
}

function useSecureCookie(req) {
  return req.secure || req.headers['x-forwarded-proto'] === 'https';
}

function setRoleCookie(req, res, role, token, days) {
  const secure = useSecureCookie(req);
  res.cookie(role === 'manager' ? 'sm_admin' : 'sm_staff', token, {
    httpOnly: true,
    // Secure previews are embedded in an iframe on another site, where a Lax
    // cookie is not sent back. None keeps the normal top-level flow working
    // and gives embedded browsers a chance to store it.
    sameSite: secure ? 'none' : 'lax',
    secure,
    path: '/',
    maxAge: days * 86400000,
  });
}

function bearerToken(req) {
  const header = String(req.headers.authorization || '');
  return header.startsWith('Bearer ') ? header.slice(7).trim() : '';
}

function requestTokens(req, role) {
  return [parseCookies(req)[role === 'manager' ? 'sm_admin' : 'sm_staff'], bearerToken(req)].filter(
    Boolean,
  );
}

function clearRoleCookie(res, role) {
  res.clearCookie(role === 'manager' ? 'sm_admin' : 'sm_staff', { path: '/' });
}

function managerLocationIds(row) {
  try {
    const parsed = JSON.parse(row?.location_ids || 'null');
    return Array.isArray(parsed) ? parsed.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

/** Managers with no hotel list are owner-level and can manage other managers. */
function managesAllHotels(row) {
  return managerLocationIds(row).length === 0;
}

/* ------------------------------------------------------------------ */
/* hotel scope for limited managers                                    */
/* ------------------------------------------------------------------ */

/** The hotels a manager may see, or null for an all-hotels manager. */
function managerScope(row) {
  const ids = managerLocationIds(row);
  return ids.length ? new Set(ids) : null;
}

function inScope(scope, locationIds) {
  return !scope || (locationIds || []).some((id) => scope.has(id));
}

function templateLocations(template) {
  if (Array.isArray(template?.locationIds)) return template.locationIds;
  return template?.locationId ? [template.locationId] : [];
}

function employeeVisible(scope, employee) {
  return inScope(scope, employee?.locationIds);
}

/** The part of the schedule a limited manager is allowed to see. */
function scopeState(state, scope) {
  if (!state || !scope) return state;
  const employees = (state.employees || []).filter((employee) => employeeVisible(scope, employee));
  const visibleEmployees = new Set(employees.map((employee) => employee.id));
  const templates = (state.templates || []).filter((template) =>
    inScope(scope, templateLocations(template)),
  );
  const visibleTemplates = new Set(templates.map((template) => template.id));
  const plans = {};
  for (const [week, plan] of Object.entries(state.plans || {})) {
    if (!plan) continue;
    const overrides = {};
    for (const [date, byTemplate] of Object.entries(plan.overrides || {})) {
      const kept = Object.fromEntries(
        Object.entries(byTemplate || {}).filter(([templateId]) => visibleTemplates.has(templateId)),
      );
      if (Object.keys(kept).length) overrides[date] = kept;
    }
    // Their view of the week's status covers only their hotels.
    const mine = (state.locations || []).filter((location) => scope.has(location.id));
    const locationStatus = Object.fromEntries(
      mine.map((location) => [
        location.id,
        plan.locationStatus?.[location.id] ?? { status: plan.status },
      ]),
    );
    plans[week] = {
      ...plan,
      assignments: (plan.assignments || []).filter((assignment) => scope.has(assignment.locationId)),
      ...(plan.overrides ? { overrides } : {}),
      locationStatus,
      status:
        mine.length > 0 && mine.every((location) => locationStatus[location.id].status === 'published')
          ? 'published'
          : plan.status === 'draft'
            ? 'draft'
            : 'review',
    };
  }
  return {
    ...state,
    locations: (state.locations || []).filter((location) => scope.has(location.id)),
    employees: employees.map((employee) => ({
      ...employee,
      locationIds: employee.locationIds.filter((id) => scope.has(id)),
      homeLocationId:
        employee.homeLocationId && scope.has(employee.homeLocationId)
          ? employee.homeLocationId
          : undefined,
    })),
    templates: templates.map((template) => {
      const { locationId: _legacy, ...rest } = template;
      return { ...rest, locationIds: templateLocations(template).filter((id) => scope.has(id)) };
    }),
    requests: (state.requests || []).filter((request) => visibleEmployees.has(request.employeeId)),
    plans,
  };
}

function clockMinutes(value) {
  const [hours, minutes] = String(value || '').split(':').map(Number);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return null;
  return hours * 60 + minutes;
}

/** A shift as one absolute minute span, so overnight work compares cleanly. */
function assignmentSpan(item) {
  const startMin = clockMinutes(item.start);
  let endMin = clockMinutes(item.end);
  if (startMin == null || endMin == null) return null;
  if (endMin <= startMin) endMin += 24 * 60;
  const day = Date.parse(`${item.date}T00:00:00Z`);
  if (Number.isNaN(day)) return null;
  const base = day / 60000;
  return { start: base + startMin, end: base + endMin };
}

function spansOverlap(a, b) {
  return a.start < b.end && a.end > b.start;
}

/**
 * Put a limited manager's edited view back into the full schedule. Anything at
 * hotels outside their list is taken from the saved copy, so they cannot change
 * or delete it. Company-wide settings (name, rules, certificates) stay as saved.
 */
function mergeScopedState(full, incoming, scope) {
  const out = { ...full };
  // Shifts refused because a shared team member is already booked elsewhere.
  const conflicts = [];

  const incomingLocations = new Map((incoming.locations || []).map((item) => [item.id, item]));
  out.locations = full.locations.map((location) => {
    if (!scope.has(location.id)) return location;
    const edited = incomingLocations.get(location.id);
    // The week start is shared by every hotel, so it stays as saved.
    return edited ? { ...edited, id: location.id, weekStartsOn: location.weekStartsOn } : location;
  });

  const mergePlaced = (saved, edited, locationsOf) => {
    const hidden = locationsOf(saved).filter((id) => !scope.has(id));
    const shown = edited ? locationsOf(edited).filter((id) => scope.has(id)) : [];
    return [...new Set([...shown, ...hidden])];
  };

  // Team members.
  const incomingEmployees = new Map((incoming.employees || []).map((item) => [item.id, item]));
  const fullEmployeeIds = new Set(full.employees.map((item) => item.id));
  const employees = [];
  for (const saved of full.employees) {
    if (!employeeVisible(scope, saved)) {
      employees.push(saved);
      continue;
    }
    const edited = incomingEmployees.get(saved.id);
    const locationIds = mergePlaced(saved, edited, (item) => item.locationIds || []);
    if (!locationIds.length) continue; // Removed, and they work nowhere else.
    const base = edited || saved;
    const keepHome = saved.homeLocationId && !scope.has(saved.homeLocationId);
    const homeLocationId = keepHome
      ? saved.homeLocationId
      : base.homeLocationId && locationIds.includes(base.homeLocationId)
        ? base.homeLocationId
        : edited
          ? undefined
          : locationIds[0];
    employees.push({ ...base, id: saved.id, locationIds, homeLocationId });
  }
  for (const added of incoming.employees || []) {
    if (fullEmployeeIds.has(added.id)) continue;
    const locationIds = (added.locationIds || []).filter((id) => scope.has(id));
    if (!locationIds.length) continue;
    employees.push({
      ...added,
      locationIds,
      homeLocationId: locationIds.includes(added.homeLocationId) ? added.homeLocationId : undefined,
    });
  }
  out.employees = employees;

  // Standard shifts.
  const incomingTemplates = new Map((incoming.templates || []).map((item) => [item.id, item]));
  const fullTemplateIds = new Set(full.templates.map((item) => item.id));
  const templates = [];
  const scopedTemplateIds = new Set();
  for (const saved of full.templates) {
    if (!inScope(scope, templateLocations(saved))) {
      templates.push(saved);
      continue;
    }
    scopedTemplateIds.add(saved.id);
    const edited = incomingTemplates.get(saved.id);
    const locationIds = mergePlaced(saved, edited, templateLocations);
    if (!locationIds.length) continue;
    const { locationId: _legacy, ...base } = edited || saved;
    templates.push({ ...base, id: saved.id, locationIds });
  }
  for (const added of incoming.templates || []) {
    if (fullTemplateIds.has(added.id)) continue;
    const locationIds = templateLocations(added).filter((id) => scope.has(id));
    if (!locationIds.length) continue;
    const { locationId: _legacy, ...base } = added;
    templates.push({ ...base, locationIds });
    scopedTemplateIds.add(added.id);
  }
  out.templates = templates;

  // Leave requests: their own team's come from the edit, everyone else's stay.
  const visibleAfter = new Set(
    employees.filter((item) => employeeVisible(scope, item)).map((item) => item.id),
  );
  const hiddenAfter = new Set(
    employees.filter((item) => !employeeVisible(scope, item)).map((item) => item.id),
  );
  out.requests = [
    ...full.requests.filter((request) => hiddenAfter.has(request.employeeId)),
    ...(incoming.requests || []).filter((request) => visibleAfter.has(request.employeeId)),
  ];

  // Schedules: only shifts at their own hotels come from the edit.
  const plans = {};
  const weeks = new Set([...Object.keys(full.plans || {}), ...Object.keys(incoming.plans || {})]);
  for (const week of weeks) {
    const saved = full.plans?.[week];
    const edited = incoming.plans?.[week];
    if (!saved && !edited) continue;
    const outside = (saved?.assignments || []).filter((item) => !scope.has(item.locationId));
    // Shifts at hotels this manager cannot see. A shared team member may already
    // be working one of them, so those times are busy even though they are hidden.
    const outsideSpans = new Map();
    for (const item of outside) {
      const span = assignmentSpan(item);
      if (!span) continue;
      const list = outsideSpans.get(item.employeeId) || [];
      list.push(span);
      outsideSpans.set(item.employeeId, list);
    }
    // Their own hotels' shifts, never handed to someone from a hotel they can't see.
    const inside = [];
    for (const item of edited?.assignments || []) {
      if (!scope.has(item.locationId) || hiddenAfter.has(item.employeeId)) continue;
      const span = assignmentSpan(item);
      // Refuse a double-booking: shared staff already have a shift at another
      // hotel at this time. Dropping it here is the only place the whole rota is
      // visible, so the manager's edited view cannot know on its own.
      if (span && (outsideSpans.get(item.employeeId) || []).some((other) => spansOverlap(other, span))) {
        conflicts.push({
          employeeId: item.employeeId,
          date: item.date,
          start: item.start,
          end: item.end,
        });
        continue;
      }
      inside.push(item);
    }
    const meta = edited || saved;
    const overrides = {};
    const dates = new Set([
      ...Object.keys(saved?.overrides || {}),
      ...Object.keys(edited?.overrides || {}),
    ]);
    for (const date of dates) {
      const kept = {
        ...Object.fromEntries(
          Object.entries(saved?.overrides?.[date] || {}).filter(([id]) => !scopedTemplateIds.has(id)),
        ),
        ...Object.fromEntries(
          Object.entries(edited?.overrides?.[date] || {}).filter(([id]) => scopedTemplateIds.has(id)),
        ),
      };
      if (Object.keys(kept).length) overrides[date] = kept;
    }
    const plan = { ...meta, weekStart: week, assignments: [...outside, ...inside] };
    // Publishing is per hotel: their hotels follow the edit, every other hotel
    // keeps its saved status, so they can only publish or reopen their own.
    const locationStatus = {};
    for (const location of full.locations) {
      const source = scope.has(location.id) && edited ? edited : saved;
      const status = source ? hotelStatus(source, location.id) : 'review';
      const publishedAt =
        source?.locationStatus?.[location.id]?.publishedAt ||
        (status === 'published' ? source?.publishedAt : undefined);
      locationStatus[location.id] = publishedAt ? { status, publishedAt } : { status };
    }
    plan.locationStatus = locationStatus;
    const allPublished =
      full.locations.length > 0 &&
      full.locations.every((location) => locationStatus[location.id].status === 'published');
    plan.status = allPublished ? 'published' : 'review';
    if (saved?.overrides || edited?.overrides) plan.overrides = overrides;
    else delete plan.overrides;
    plans[week] = plan;
  }
  out.plans = plans;
  return { state: out, conflicts };
}

function publicManager(row, state) {
  if (!row) return null;
  const locations = managerLocationIds(row);
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    active: row.active !== 0,
    locationIds: locations,
    // No saved list means the original owner account: every hotel.
    locationNames: state
      ? state.locations
          .filter((location) => !locations.length || locations.includes(location.id))
          .map((location) => location.name)
      : [],
  };
}

/**
 * locationIds: the hotels an entry is about, so managers limited to some hotels
 * only see their own. null means company-wide (all-hotels managers only).
 */
function audit(actor, action, summary, weekStart = null, detail = null, locationIds = null) {
  const text = String(summary || '').trim();
  if (!text) return;
  db.prepare(
    `INSERT INTO audit_log (id, at, actor, actor_role, action, summary, week_start, detail, actor_id, location_ids)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    uid('log'),
    nowIso(),
    actor?.name || 'System',
    actor?.role || 'system',
    action,
    text.slice(0, 1200),
    weekStart,
    detail ? JSON.stringify(detail).slice(0, 12000) : null,
    actor?.id || null,
    Array.isArray(locationIds) ? JSON.stringify([...new Set(locationIds)]) : null,
  );
}

function notify(kind, title, body, tradeId = null) {
  db.prepare(
    'INSERT INTO notifications (id, kind, title, body, trade_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(uid('ntf'), kind, title, body, tradeId, nowIso());
}

function listNotifications(manager) {
  const scope = managerScope(manager);
  const rows = db
    .prepare(
      `SELECT n.*, t.location_id AS trade_location,
         CASE WHEN r.manager_id IS NULL THEN 0 ELSE 1 END AS is_read
       FROM notifications n
       LEFT JOIN notification_reads r ON r.notification_id = n.id AND r.manager_id = ?
       LEFT JOIN trades t ON t.id = n.trade_id
       ORDER BY n.created_at DESC LIMIT 300`,
    )
    .all(manager.id)
    // A manager limited to some hotels only hears about their own hotels.
    .filter((row) => !scope || (row.trade_location && scope.has(row.trade_location)))
    .slice(0, 50);
  return {
    items: rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      title: row.title,
      body: row.body,
      tradeId: row.trade_id || null,
      createdAt: row.created_at,
      read: Boolean(row.is_read),
    })),
    unread: rows.filter((row) => !row.is_read).length,
  };
}

/* ------------------------------------------------------------------ */
/* sessions                                                            */
/* ------------------------------------------------------------------ */

function createSession(role, subjectId, days, req, res, expiresAt = null) {
  const token = randomToken();
  const id = uid('ses');
  const defaultExpiry = addDaysFromNow(days);
  // A manager can shorten access as well as extend it, so an explicit cutoff
  // always wins over the default session length.
  const expiry = expiresAt || defaultExpiry;
  db.prepare(
    `INSERT INTO sessions (id, token_hash, role, subject_id, created_at, expires_at, last_seen_at, revoked_at, user_agent)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
  ).run(
    id,
    sha256(token),
    role,
    subjectId,
    nowIso(),
    expiry,
    nowIso(),
    String(req.headers['user-agent'] || '').slice(0, 300),
  );
  // The staff cookie lives longer than a staff session so a manager can extend
  // access over a holiday without the browser dropping the token. The database
  // session still requires the weekly re-scan.
  setRoleCookie(req, res, role, token, role === 'staff' ? 30 : days);
  return token;
}

function readSession(req, role) {
  // The cookie works for normal browsing. The bearer token is the fallback for
  // browsers that block the cookie inside an embedded preview.
  for (const raw of requestTokens(req, role)) {
    const row = db
      .prepare('SELECT * FROM sessions WHERE token_hash = ? AND role = ?')
      .get(sha256(raw), role);
    if (!row || row.revoked_at || row.expires_at <= nowIso()) continue;
    db.prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ?').run(nowIso(), row.id);
    return row;
  }
  return null;
}

function currentManager(req) {
  const session = readSession(req, 'manager');
  if (!session) return null;
  const manager = db.prepare('SELECT * FROM managers WHERE id = ?').get(session.subject_id);
  if (!manager || manager.active === 0) return null;
  return manager;
}

function currentStaff(req) {
  const session = readSession(req, 'staff');
  if (!session) return null;
  const parsed = readState();
  const employee = parsed.state?.employees?.find((e) => e.id === session.subject_id);
  const access = db
    .prepare('SELECT * FROM staff_access WHERE employee_id = ?')
    .get(session.subject_id);
  if (!employee || !access || !access.active) {
    db.prepare('UPDATE sessions SET revoked_at = ? WHERE id = ?').run(nowIso(), session.id);
    return null;
  }
  return { session, employee, access };
}

function revokeStaffSessions(employeeId) {
  db.prepare(
    `UPDATE sessions SET revoked_at = ? WHERE role = 'staff' AND subject_id = ? AND revoked_at IS NULL`,
  ).run(nowIso(), employeeId);
}

function revokeSessionsForLocation(state, locationId) {
  const ids = state.employees
    .filter((e) => e.locationIds.includes(locationId))
    .map((e) => e.id);
  for (const id of ids) revokeStaffSessions(id);
}

function requireManager(req, res, next) {
  const manager = currentManager(req);
  if (!manager) return res.status(401).json({ error: 'Manager sign-in required.' });
  req.manager = manager;
  next();
}

function requireStaff(req, res, next) {
  const staff = currentStaff(req);
  if (!staff) return res.status(401).json({ error: 'Staff sign-in required.' });
  req.staffSession = staff.session;
  req.employee = staff.employee;
  req.staffAccess = staff.access;
  next();
}

/* ------------------------------------------------------------------ */
/* app state                                                           */
/* ------------------------------------------------------------------ */

function readState() {
  const row = db.prepare('SELECT json, revision FROM app_state WHERE id = 1').get();
  if (!row) return { state: null, revision: 0 };
  try {
    return { state: JSON.parse(row.json), revision: Number(row.revision) };
  } catch {
    return { state: null, revision: 0 };
  }
}

function validState(state) {
  return (
    state &&
    typeof state === 'object' &&
    typeof state.companyName === 'string' &&
    Array.isArray(state.locations) &&
    Array.isArray(state.employees) &&
    Array.isArray(state.templates) &&
    Array.isArray(state.requests) &&
    state.plans &&
    typeof state.plans === 'object'
  );
}

function personName(state, employeeId) {
  return state?.employees?.find((item) => item.id === employeeId)?.name || 'Removed team member';
}

function assignmentText(state, assignment) {
  const template = state?.templates?.find((item) => item.id === assignment.templateId);
  return `${personName(state, assignment.employeeId)} ${assignment.date} ${assignment.start}–${assignment.end} (${template?.label || assignment.role})`;
}

/** Human-readable changes between two versions of one week's assignments. */
function diffAssignments(before, after, oldList, newList) {
  const oldMap = new Map(oldList.map((item) => [item.id, item]));
  const newMap = new Map(newList.map((item) => [item.id, item]));
  const out = [];
  for (const [id, next] of newMap) {
    const old = oldMap.get(id);
    if (!old) {
      out.push(`added ${assignmentText(after, next)}`);
    } else if (old.employeeId !== next.employeeId) {
      out.push(`${assignmentText(before, old)} → ${personName(after, next.employeeId)}`);
    } else if (old.start !== next.start || old.end !== next.end) {
      out.push(
        `${personName(after, next.employeeId)} ${next.date} ${old.start}–${old.end} → ${next.start}–${next.end}`,
      );
    } else if (old.locationId !== next.locationId) {
      out.push(`${personName(after, next.employeeId)} ${next.date} moved hotel`);
    }
  }
  for (const [id, old] of oldMap) {
    if (!newMap.has(id)) out.push(`removed ${assignmentText(before, old)}`);
  }
  return out;
}

/** What a save changed, in plain language, for the activity log. */
function stateChangeEntries(before, after) {
  if (!before) return [];
  const entries = [];

  const weeks = new Set([
    ...Object.keys(before.plans || {}),
    ...Object.keys(after.plans || {}),
  ]);
  for (const week of [...weeks].sort()) {
    const oldPlan = before.plans?.[week];
    const newPlan = after.plans?.[week];
    if (!newPlan) continue;
    const weekLocations = [
      ...new Set(
        [...(oldPlan?.assignments || []), ...(newPlan.assignments || [])].map((item) => item.locationId),
      ),
    ];
    // Each hotel can be published on its own, so publishing is logged per hotel.
    const hotelIds = [
      ...new Set([...(after.locations || []).map((item) => item.id), ...weekLocations]),
    ];
    const hotelName = (id) => (after.locations || []).find((item) => item.id === id)?.name || 'a hotel';
    for (const locationId of hotelIds) {
      const was = oldPlan ? hotelStatus(oldPlan, locationId) === 'published' : false;
      const now = hotelStatus(newPlan, locationId) === 'published';
      const label = hotelIds.length > 1 ? ` at ${hotelName(locationId)}` : '';
      if (was && !now) {
        entries.push({
          action: 'published-reopen',
          weekStart: week,
          locationIds: [locationId],
          summary: `Reopened the published rota${label} for the week of ${week} for changes.`,
        });
      }
      if (now && !was) {
        const count = (newPlan.assignments || []).filter((item) => item.locationId === locationId).length;
        entries.push({
          action: 'publish',
          weekStart: week,
          locationIds: [locationId],
          summary: `Published the rota${label} for the week of ${week} — ${count} shifts.`,
        });
      }
    }
    // Shift-by-shift changes are logged per hotel, naming only that hotel's people.
    const logEdits = (suffix, shouldLog) => {
      for (const locationId of weekLocations) {
        if (!shouldLog(locationId)) continue;
        const changes = diffAssignments(
          before,
          after,
          (oldPlan?.assignments || []).filter((item) => item.locationId === locationId),
          (newPlan.assignments || []).filter((item) => item.locationId === locationId),
        );
        if (!changes.length) continue;
        const shown = changes.slice(0, 4).join('; ');
        const hotel =
          weekLocations.length > 1
            ? (after.locations || []).find((item) => item.id === locationId)?.name
            : '';
        entries.push({
          action: 'published-edit',
          weekStart: week,
          locationIds: [locationId],
          summary: `Changed ${changes.length} shift${changes.length === 1 ? '' : 's'}${hotel ? ` at ${hotel}` : ''} on the published rota for the week of ${week}${suffix}: ${shown}${changes.length > 4 ? `; +${changes.length - 4} more` : ''}.`,
        });
      }
    };
    const publishedIn = (plan, id) => Boolean(plan) && hotelStatus(plan, id) === 'published';
    logEdits('', (id) => publishedIn(newPlan, id) && publishedIn(oldPlan, id));
    // Editing a published rota reopens it for approval. Keep recording the
    // individual shift changes while it sits in review, so the paper trail is
    // never just "reopened" with no detail.
    if (oldPlan) {
      logEdits(
        ' (now reopened for approval)',
        (id) =>
          !publishedIn(newPlan, id) &&
          Boolean(
            oldPlan.locationStatus?.[id]?.publishedAt ||
              newPlan.locationStatus?.[id]?.publishedAt ||
              oldPlan.publishedAt ||
              newPlan.publishedAt,
          ),
      );
    }
  }

  const oldEmployees = new Map((before.employees || []).map((item) => [item.id, item]));
  const newEmployees = new Map((after.employees || []).map((item) => [item.id, item]));
  const added = [...newEmployees.values()]
    .filter((item) => !oldEmployees.has(item.id))
    .map((item) => item.name);
  const removed = [...oldEmployees.values()]
    .filter((item) => !newEmployees.has(item.id))
    .map((item) => item.name);
  const edited = [...newEmployees.values()]
    .filter((item) => {
      const old = oldEmployees.get(item.id);
      return old && JSON.stringify(old) !== JSON.stringify(item);
    })
    .map((item) => item.name);
  if (added.length || removed.length || edited.length) {
    // One entry per hotel, naming only that hotel's people, so a manager
    // limited to some hotels never reads about anyone else's team.
    const addedPeople = [...newEmployees.values()].filter((item) => !oldEmployees.has(item.id));
    const removedPeople = [...oldEmployees.values()].filter((item) => !newEmployees.has(item.id));
    const editedPeople = [...newEmployees.values()].filter((item) => {
      const old = oldEmployees.get(item.id);
      return old && JSON.stringify(old) !== JSON.stringify(item);
    });
    const locationsOf = (item) => (item.locationIds?.length ? item.locationIds : ['']);
    const groups = new Set(
      [...addedPeople, ...removedPeople, ...editedPeople].flatMap((item) => locationsOf(item)),
    );
    const hotelName = (id) =>
      (after.locations || before.locations || []).find((item) => item.id === id)?.name || '';
    for (const locationId of groups) {
      const here = (list) =>
        list.filter((item) => locationsOf(item).includes(locationId)).map((item) => item.name);
      const groupAdded = here(addedPeople);
      const groupRemoved = here(removedPeople);
      const groupEdited = here(editedPeople);
      const parts = [];
      if (groupAdded.length) parts.push(`added ${groupAdded.join(', ')}`);
      if (groupRemoved.length) parts.push(`removed ${groupRemoved.join(', ')}`);
      if (groupEdited.length) {
        parts.push(
          `updated ${groupEdited.length > 4 ? `${groupEdited.slice(0, 4).join(', ')} and ${groupEdited.length - 4} more` : groupEdited.join(', ')}`,
        );
      }
      const label = groups.size > 1 && hotelName(locationId) ? ` (${hotelName(locationId)})` : '';
      entries.push({
        action: 'team',
        weekStart: null,
        summary: `Team changes${label}: ${parts.join('; ')}.`,
        locationIds: locationId ? [locationId] : null,
      });
    }
  }

  const templateSignature = (state) => JSON.stringify(state.templates || []);
  if (templateSignature(before) !== templateSignature(after)) {
    const oldIds = new Set((before.templates || []).map((item) => item.id));
    const newIds = new Set((after.templates || []).map((item) => item.id));
    const addedTemplates = [...newIds].filter((id) => !oldIds.has(id)).length;
    const removedTemplates = [...oldIds].filter((id) => !newIds.has(id)).length;
    const changedTemplates = (after.templates || []).filter((item) => {
      const old = (before.templates || []).find((candidate) => candidate.id === item.id);
      return old && JSON.stringify(old) !== JSON.stringify(item);
    }).length;
    const parts = [];
    if (addedTemplates) parts.push(`${addedTemplates} added`);
    if (removedTemplates) parts.push(`${removedTemplates} removed`);
    if (changedTemplates) parts.push(`${changedTemplates} changed`);
    const changedTemplateLocations = [...(before.templates || []), ...(after.templates || [])]
      .filter((item) => {
        const other = (before.templates || []).includes(item)
          ? (after.templates || []).find((candidate) => candidate.id === item.id)
          : (before.templates || []).find((candidate) => candidate.id === item.id);
        return !other || JSON.stringify(other) !== JSON.stringify(item);
      })
      .flatMap((item) => templateLocations(item));
    entries.push({
      action: 'coverage',
      weekStart: null,
      locationIds: changedTemplateLocations,
      summary: `Coverage updated: ${parts.join(', ') || 'shift lines changed'}.`,
    });
  }

  if (JSON.stringify(before.locations || []) !== JSON.stringify(after.locations || [])) {
    const changedLocations = [...(before.locations || []), ...(after.locations || [])]
      .filter((item) => {
        const other = (before.locations || []).includes(item)
          ? (after.locations || []).find((candidate) => candidate.id === item.id)
          : (before.locations || []).find((candidate) => candidate.id === item.id);
        return !other || JSON.stringify(other) !== JSON.stringify(item);
      })
      .map((item) => item.id);
    entries.push({
      action: 'locations',
      weekStart: null,
      summary: 'Hotel list updated.',
      locationIds: changedLocations,
    });
  }
  if (JSON.stringify(before.rules || {}) !== JSON.stringify(after.rules || {})) {
    entries.push({ action: 'rules', weekStart: null, summary: 'Scheduling rules updated.' });
  }
  if (before.companyName !== after.companyName) {
    entries.push({
      action: 'company',
      weekStart: null,
      summary: `Company name changed to “${after.companyName}”.`,
    });
  }

  const requestLocations = (request) =>
    (after.employees || before.employees || []).find((item) => item.id === request.employeeId)
      ?.locationIds || [];
  const oldRequests = new Map((before.requests || []).map((item) => [item.id, item]));
  for (const request of after.requests || []) {
    const old = oldRequests.get(request.id);
    if (!old) {
      entries.push({
        action: 'request',
        weekStart: null,
        locationIds: requestLocations(request),
        summary: `New request from ${personName(after, request.employeeId)}: ${request.start} to ${request.end}.`,
      });
    } else if (old.status !== request.status) {
      entries.push({
        action: 'request-decision',
        weekStart: null,
        locationIds: requestLocations(request),
        summary: `Marked ${personName(after, request.employeeId)}'s ${request.start}–${request.end} request as ${request.status}.`,
      });
    }
  }

  return entries;
}

let stateLock = Promise.resolve();
function withStateLock(fn) {
  const next = stateLock.then(fn, fn);
  stateLock = next.catch(() => {});
  return next;
}

function saveStateUnlocked(state, expectedRevision, actor = null) {
  const current = readState();
  if (!validState(state)) {
    const error = new Error('That schedule data is not in the expected shape.');
    error.status = 400;
    throw error;
  }
  if (expectedRevision != null && current.revision !== Number(expectedRevision)) {
    return { conflict: true, state: current.state, revision: current.revision };
  }
  const revision = current.revision + 1;
  if (current.state === null) {
    db.prepare('INSERT INTO app_state (id, json, revision, updated_at) VALUES (1, ?, ?, ?)').run(
      JSON.stringify(state),
      revision,
      nowIso(),
    );
  } else {
    db.prepare('UPDATE app_state SET json = ?, revision = ?, updated_at = ? WHERE id = 1').run(
      JSON.stringify(state),
      revision,
      nowIso(),
    );
  }
  reconcileAccess(state);
  if (actor) {
    for (const entry of stateChangeEntries(current.state, state)) {
      audit(actor, entry.action, entry.summary, entry.weekStart, null, entry.locationIds ?? null);
    }
  }
  return { revision };
}

function saveStateLocked(state, expectedRevision, actor = null) {
  return withStateLock(() => saveStateUnlocked(state, expectedRevision, actor));
}

/* ------------------------------------------------------------------ */
/* access data                                                         */
/* ------------------------------------------------------------------ */

function ensureAccessRows(state) {
  const insert = db.prepare(
    'INSERT OR IGNORE INTO staff_access (employee_id, active, created_at) VALUES (?, 1, ?)',
  );
  for (const employee of state.employees) insert.run(employee.id, nowIso());
}

function accessRow(employeeId) {
  return db.prepare('SELECT * FROM staff_access WHERE employee_id = ?').get(employeeId);
}

// The printed sign-in code is the natural default lifetime for staff access.
// Use the latest current code across the hotels that person works at, and fall
// back to a fresh code's lifetime when no code exists yet.
function defaultAccessUntil(employee) {
  let latest = null;
  for (const locationId of employee.locationIds || []) {
    const row = db
      .prepare(
        `SELECT ends_at FROM access_cycles
         WHERE location_id = ? AND revoked_at IS NULL AND ends_at > ?
         ORDER BY ends_at DESC LIMIT 1`,
      )
      .get(locationId, nowIso());
    if (row && (!latest || row.ends_at > latest)) latest = row.ends_at;
  }
  return (latest || addDaysFromNow(cycleDays)).slice(0, 10);
}

// Fill the blank "Access until" date once, when a PIN is issued or the person
// first signs in. An existing date is left alone so managers stay in control.
function fillAccessUntil(employee) {
  const access = accessRow(employee.id);
  if (!access) return null;
  if (access.access_until) return access.access_until;
  const until = defaultAccessUntil(employee);
  db.prepare('UPDATE staff_access SET access_until = ? WHERE employee_id = ?').run(
    until,
    employee.id,
  );
  return until;
}

function createCycle(locationId) {
  const id = uid('cyc');
  const token = randomToken();
  const startsAt = nowIso();
  const endsAt = addDaysFromNow(cycleDays);
  db.prepare(
    `INSERT INTO access_cycles (id, location_id, token, starts_at, ends_at, created_at, revoked_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL)`,
  ).run(id, locationId, token, startsAt, endsAt, startsAt);
  return db.prepare('SELECT * FROM access_cycles WHERE id = ?').get(id);
}

function currentCycle(locationId) {
  const row = db
    .prepare(
      `SELECT * FROM access_cycles
       WHERE location_id = ? AND revoked_at IS NULL AND ends_at > ?
       ORDER BY created_at DESC LIMIT 1`,
    )
    .get(locationId, nowIso());
  return row || createCycle(locationId);
}

function rotateCycle(locationId) {
  db.prepare(
    'UPDATE access_cycles SET revoked_at = ? WHERE location_id = ? AND revoked_at IS NULL',
  ).run(nowIso(), locationId);
  return createCycle(locationId);
}

function cycleFromToken(token) {
  const row = db
    .prepare(
      `SELECT * FROM access_cycles
       WHERE token = ? AND revoked_at IS NULL AND ends_at > ?
       LIMIT 1`,
    )
    .get(String(token || ''), nowIso());
  return row || null;
}

function ensureCycles(state) {
  for (const location of state.locations) currentCycle(location.id);
}

function getSettings() {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const map = Object.fromEntries(rows.map((row) => [row.key, row.value]));
  const visibility = map.teamVisibility;
  return {
    teamVisibility: ['names', 'counts', 'own'].includes(visibility) ? visibility : 'counts',
    requireAck: map.requireAck === undefined ? true : map.requireAck === '1',
    // Managers can switch the trade board off entirely.
    tradesEnabled: map.tradesEnabled === undefined ? true : map.tradesEnabled === '1',
  };
}

function saveSettings(next) {
  const visibility = ['names', 'counts', 'own'].includes(next.teamVisibility)
    ? next.teamVisibility
    : 'counts';
  const requireAck = next.requireAck ? '1' : '0';
  db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).run('teamVisibility', visibility);
  db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).run('requireAck', requireAck);
  if (next.tradesEnabled !== undefined) {
    db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    ).run('tradesEnabled', next.tradesEnabled ? '1' : '0');
  }
  return getSettings();
}

function recordCheckin(employeeId, state) {
  const weekStart = startOfWeek(todayIso(), weekStartsOnOf(state));
  const now = nowIso();
  db.prepare(
    `INSERT INTO checkins (employee_id, week_start, first_seen_at, last_seen_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(employee_id, week_start)
     DO UPDATE SET last_seen_at = excluded.last_seen_at`,
  ).run(employeeId, weekStart, now, now);
}

function setPin(employeeId, pin) {
  const { hash, salt } = hashSecret(pin);
  db.prepare(
    `UPDATE staff_access
     SET pin_hash = ?, pin_salt = ?, pin_set_at = ?
     WHERE employee_id = ?`,
  ).run(hash, salt, nowIso(), employeeId);
}

function activePinOwner(pin, exceptEmployeeId) {
  const rows = db
    .prepare(
      'SELECT employee_id, pin_hash, pin_salt FROM staff_access WHERE active = 1 AND pin_hash IS NOT NULL',
    )
    .all();
  for (const row of rows) {
    if (row.employee_id === exceptEmployeeId) continue;
    if (verifySecret(pin, row.pin_hash, row.pin_salt)) return row.employee_id;
  }
  return null;
}

function generatePin(employeeId) {
  let pin = randomPin();
  for (let attempt = 0; attempt < 20 && activePinOwner(pin, employeeId); attempt += 1) {
    pin = randomPin();
  }
  setPin(employeeId, pin);
  return pin;
}

function reconcileAccess(state) {
  const employeeIds = new Set(state.employees.map((employee) => employee.id));
  const rows = db.prepare('SELECT employee_id FROM staff_access').all();
  for (const row of rows) {
    if (!employeeIds.has(row.employee_id)) {
      db.prepare('UPDATE staff_access SET active = 0 WHERE employee_id = ?').run(row.employee_id);
      revokeStaffSessions(row.employee_id);
    }
  }

  // Approved leave automatically keeps a staff session alive until a few days
  // after they return, so a holiday never locks someone out.
  for (const request of state.requests) {
    if (request.status !== 'approved' || !dateOnly(request.end)) continue;
    const until = endOfDatePlusDays(request.end, 3);
    if (until <= nowIso()) continue;
    db.prepare(
      `UPDATE sessions
       SET expires_at = CASE WHEN expires_at < ? THEN ? ELSE expires_at END
       WHERE role = 'staff' AND subject_id = ? AND revoked_at IS NULL`,
    ).run(until, until, request.employeeId);
  }
}

/* ------------------------------------------------------------------ */
/* rate limiting                                                       */
/* ------------------------------------------------------------------ */

const attempts = new Map();

function attemptKey(req, suffix) {
  return `${req.ip || 'local'}|${suffix}`;
}

function isLocked(key) {
  const row = attempts.get(key);
  if (!row) return false;
  if (row.until && row.until > Date.now()) return true;
  if (row.until && row.until <= Date.now()) attempts.delete(key);
  return false;
}

function noteFailure(key, limit = 5, minutes = 15) {
  const row = attempts.get(key) || { count: 0, until: 0 };
  row.count += 1;
  if (row.count >= limit) row.until = Date.now() + minutes * 60000;
  attempts.set(key, row);
}

function clearFailures(key) {
  attempts.delete(key);
}

function clearEmployeePinFailures(employeeId) {
  for (const key of [...attempts.keys()]) {
    if (key.endsWith(`|pin:${employeeId}`)) attempts.delete(key);
  }
}

function lockMessage(res, minutes = 15) {
  return res.status(429).json({
    error: `Too many attempts. Try again in ${minutes} minutes, or ask a manager to reset your PIN.`,
  });
}

/* ------------------------------------------------------------------ */
/* authentication                                                      */
/* ------------------------------------------------------------------ */

app.get('/api/auth/status', (req, res) => {
  const count = Number(db.prepare('SELECT COUNT(*) AS c FROM managers').get().c);
  const manager = currentManager(req);
  res.json({
    managerExists: count > 0,
    authenticated: Boolean(manager),
    manager: manager ? publicManager(manager, readState().state) : null,
  });
});

app.post('/api/auth/setup', (req, res) => {
  const count = Number(db.prepare('SELECT COUNT(*) AS c FROM managers').get().c);
  if (count > 0) return res.status(409).json({ error: 'A manager account already exists.' });

  const name = String(req.body?.name || '').trim();
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  if (!name) return res.status(400).json({ error: 'Enter your name.' });
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return res.status(400).json({ error: 'Enter a valid email address.' });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: 'Use a password of at least 8 characters.' });
  }

  const { hash, salt } = hashSecret(password);
  const id = uid('mgr');
  try {
    db.prepare(
      'INSERT INTO managers (id, name, email, password_hash, password_salt, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(id, name, email, hash, salt, nowIso());
  } catch {
    return res.status(409).json({ error: 'That email is already registered.' });
  }
  const token = createSession('manager', id, managerSessionDays, req, res);
  res.json({ ok: true, token, manager: { id, name, email } });
});

app.post('/api/auth/login', (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  const key = attemptKey(req, `login:${email}`);
  if (isLocked(key)) return lockMessage(res);

  const manager = db.prepare('SELECT * FROM managers WHERE email = ?').get(email);
  if (
    !manager ||
    manager.active === 0 ||
    !verifySecret(password, manager.password_hash, manager.password_salt)
  ) {
    noteFailure(key, 8, 15);
    return res.status(401).json({ error: 'Email or password is incorrect.' });
  }

  clearFailures(key);
  const token = createSession('manager', manager.id, managerSessionDays, req, res);
  res.json({ ok: true, token, manager: publicManager(manager, readState().state) });
});

app.post('/api/auth/logout', (req, res) => {
  for (const raw of requestTokens(req, 'manager')) {
    db.prepare('UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND role = ?').run(
      nowIso(),
      sha256(raw),
      'manager',
    );
  }
  clearRoleCookie(res, 'manager');
  res.json({ ok: true });
});

/* ------------------------------------------------------------------ */
/* manager schedule state                                              */
/* ------------------------------------------------------------------ */

app.get('/api/state', requireManager, (req, res) => {
  const { state, revision } = readState();
  res.json({ state: scopeState(state, managerScope(req.manager)), revision });
});

app.put('/api/state', requireManager, async (req, res, next) => {
  try {
    const scope = managerScope(req.manager);
    const actor = { id: req.manager.id, name: req.manager.name, role: 'manager' };
    const result = await withStateLock(() => {
      if (!scope) return saveStateUnlocked(req.body?.state, req.body?.baseRevision, actor);
      // A manager limited to some hotels edits only their part of the schedule.
      const current = readState();
      if (!current.state) {
        throw Object.assign(new Error('An all-hotels manager has to set up the schedule first.'), {
          status: 403,
        });
      }
      if (!validState(req.body?.state)) {
        throw Object.assign(new Error('That schedule data is not in the expected shape.'), {
          status: 400,
        });
      }
      const merged = mergeScopedState(current.state, req.body.state, scope);
      const saved = saveStateUnlocked(merged.state, req.body?.baseRevision, actor);
      return { ...saved, conflicts: merged.conflicts, mergedState: merged.state };
    });
    if (result.conflict) {
      return res.status(409).json({
        error: 'Another change was saved first. The latest version has been loaded.',
        state: scopeState(result.state, scope),
        revision: result.revision,
      });
    }
    if (result.conflicts?.length) {
      // Hand back the rota as it was actually saved, so the screen does not keep
      // showing a shift that was refused.
      res.json({
        ok: true,
        revision: result.revision,
        conflicts: result.conflicts,
        state: scopeState(result.mergedState, scope),
      });
      return;
    }
    res.json({ ok: true, revision: result.revision });
  } catch (error) {
    next(error);
  }
});

/* ------------------------------------------------------------------ */
/* staff sign-in                                                       */
/* ------------------------------------------------------------------ */

app.get('/api/staff/cycle/:token', (req, res) => {
  const cycle = cycleFromToken(req.params.token);
  if (!cycle) {
    return res.status(410).json({
      error: 'This sign-in code has expired. Scan the newest printed schedule or ask your manager.',
    });
  }
  const { state } = readState();
  if (!state) {
    return res.status(404).json({ error: 'The schedule has not been set up yet.' });
  }
  ensureAccessRows(state);
  const location = state.locations.find((item) => item.id === cycle.location_id);
  if (!location) return res.status(404).json({ error: 'That hotel is no longer on the schedule.' });

  const staff = state.employees
    .filter((employee) => employee.locationIds.includes(location.id))
    .map((employee) => {
      const access = accessRow(employee.id);
      return access && access.active && access.pin_hash
        ? { id: employee.id, displayName: displayName(employee.name) }
        : null;
    })
    .filter(Boolean)
    .sort((a, b) => a.displayName.localeCompare(b.displayName));

  res.json({
    location: { id: location.id, name: location.name, color: location.color },
    endsAt: cycle.ends_at,
    staff,
  });
});

app.post('/api/staff/login', (req, res) => {
  const token = String(req.body?.token || '');
  const employeeId = String(req.body?.employeeId || '');
  const pin = String(req.body?.pin || '');
  const cycle = cycleFromToken(token);
  if (!cycle) {
    return res.status(410).json({
      error: 'This sign-in code has expired. Scan the newest printed schedule.',
    });
  }
  const { state } = readState();
  if (!state) return res.status(404).json({ error: 'The schedule is not set up yet.' });
  const employee = state.employees.find(
    (item) => item.id === employeeId && item.locationIds.includes(cycle.location_id),
  );
  const access = accessRow(employeeId);
  if (!employee || !access || !access.active || !access.pin_hash) {
    return res.status(401).json({ error: 'That PIN did not work. Ask your manager for help.' });
  }

  const key = attemptKey(req, `pin:${employeeId}`);
  if (isLocked(key)) return lockMessage(res, 15);
  if (!verifySecret(pin, access.pin_hash, access.pin_salt)) {
    noteFailure(key, 5, 15);
    return res.status(401).json({ error: 'That PIN did not work. Check the digits and try again.' });
  }

  clearFailures(key);
  const accessUntil = access.access_until || fillAccessUntil(employee);
  const extendedUntil = accessUntil ? endOfDatePlusDays(accessUntil, 0) : null;
  if (extendedUntil && extendedUntil <= nowIso()) {
    return res.status(403).json({
      error: 'Your access has ended. Ask your manager to extend the date on your staff account.',
    });
  }
  const sessionToken = createSession('staff', employeeId, staffSessionDays, req, res, extendedUntil);
  recordCheckin(employeeId, state);
  res.json({
    ok: true,
    token: sessionToken,
    employee: { id: employee.id, displayName: displayName(employee.name) },
  });
});

app.post('/api/staff/logout', (req, res) => {
  for (const raw of requestTokens(req, 'staff')) {
    db.prepare('UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND role = ?').run(
      nowIso(),
      sha256(raw),
      'staff',
    );
  }
  clearRoleCookie(res, 'staff');
  res.json({ ok: true });
});

/* ------------------------------------------------------------------ */
/* staff data                                                          */
/* ------------------------------------------------------------------ */

function buildStaffPayload(state, employee, settings) {
  const currentWeek = startOfWeek(todayIso(), weekStartsOnOf(state));
  const weekStarts = [0, 1, 2, 3].map((offset) => addDays(currentWeek, offset * 7));
  const locationIds = new Set(employee.locationIds);
  const locations = state.locations.filter((location) => locationIds.has(location.id));
  const templates = new Map(state.templates.map((template) => [template.id, template]));
  const locationById = new Map(state.locations.map((location) => [location.id, location]));

  const own = [];
  const team = [];
  const counts = new Map();

  for (const weekStart of weekStarts) {
    const plan = state.plans[weekStart];
    if (!plan) continue;
    for (const assignment of plan.assignments) {
      if (!locationIds.has(assignment.locationId)) continue;
      // Only hotels whose rota has been published are shown to staff.
      if (!hotelPublished(plan, assignment.locationId)) continue;
      const template = templates.get(assignment.templateId);
      const location = locationById.get(assignment.locationId);
      const base = {
        id: assignment.id,
        date: assignment.date,
        weekStart,
        locationId: assignment.locationId,
        locationName: location?.name || '',
        role: assignment.role,
        label: template?.label || assignment.role,
        start: assignment.start,
        end: assignment.end,
      };
      if (assignment.employeeId === employee.id) {
        own.push(base);
      } else if (settings.teamVisibility === 'names') {
        const colleague = state.employees.find((item) => item.id === assignment.employeeId);
        team.push({
          ...base,
          employeeId: assignment.employeeId,
          displayName: displayName(colleague?.name || ''),
        });
      } else if (settings.teamVisibility === 'counts') {
        const key = `${assignment.date}|${assignment.locationId}`;
        const entry = counts.get(key) || {
          date: assignment.date,
          locationId: assignment.locationId,
          locationName: location?.name || '',
          people: new Set(),
          roles: {},
        };
        entry.people.add(assignment.employeeId);
        entry.roles[assignment.role] = (entry.roles[assignment.role] || 0) + 1;
        counts.set(key, entry);
      }
    }
  }

  const leaveRequests = state.requests
    .filter((request) => request.employeeId === employee.id)
    .sort((a, b) => (a.start < b.start ? 1 : -1));
  const acknowledgements = db
    .prepare(
      `SELECT week_start, at FROM acknowledgements
       WHERE employee_id = ? AND week_start >= ?`,
    )
    .all(employee.id, currentWeek);

  return {
    employee: {
      id: employee.id,
      firstName: firstName(employee.name),
      displayName: displayName(employee.name),
      roles: employee.roles,
      locationIds: employee.locationIds,
      language: employee.language === 'es' ? 'es' : 'en',
    },
    locations,
    currentWeek,
    weeks: weekStarts.map((weekStart) => ({
      weekStart,
      published: employee.locationIds.some((id) => hotelPublished(state.plans[weekStart], id)),
    })),
    assignments: own.sort((a, b) =>
      a.date === b.date ? a.start.localeCompare(b.start) : a.date.localeCompare(b.date),
    ),
    team: settings.teamVisibility === 'names'
      ? team.sort((a, b) =>
          a.date === b.date ? a.start.localeCompare(b.start) : a.date.localeCompare(b.date),
        )
      : [],
    teamCounts: [...counts.values()]
      .map((entry) => ({
        date: entry.date,
        locationId: entry.locationId,
        locationName: entry.locationName,
        people: entry.people.size,
        roles: entry.roles,
      }))
      .sort((a, b) => a.date.localeCompare(b.date)),
    settings,
    leaveRequests,
    extra: employee.extra || [],
    acknowledgements,
  };
}

app.get('/api/staff/me', requireStaff, (req, res) => {
  const { state } = readState();
  if (!state) return res.status(404).json({ error: 'The schedule is not set up yet.' });
  const employee = state.employees.find((item) => item.id === req.employee.id);
  if (!employee) return res.status(401).json({ error: 'Your staff record is no longer active.' });
  recordCheckin(employee.id, state);
  res.json(buildStaffPayload(state, employee, getSettings()));
});

app.post('/api/staff/checkin', requireStaff, (req, res) => {
  const { state } = readState();
  recordCheckin(req.employee.id, state);
  res.json({ ok: true, weekStart: startOfWeek(todayIso(), weekStartsOnOf(state)) });
});

app.post('/api/staff/language', requireStaff, async (req, res, next) => {
  try {
    const language = req.body?.language === 'es' ? 'es' : 'en';
    await withStateLock(() => {
      const { state, revision } = readState();
      if (!state) throw Object.assign(new Error('The schedule is not set up yet.'), { status: 404 });
      const employee = state.employees.find((item) => item.id === req.employee.id);
      if (!employee) {
        throw Object.assign(new Error('Your staff record is no longer active.'), { status: 401 });
      }
      // Keep it on the employee record so the manager and every device see the same choice.
      const next = {
        ...state,
        employees: state.employees.map((item) =>
          item.id === employee.id ? { ...item, language } : item,
        ),
      };
      saveStateUnlocked(next, revision, {
        id: employee.id,
        name: employee.name,
        role: 'staff',
      });
    });
    res.json({ ok: true, language });
  } catch (error) {
    next(error);
  }
});

app.post('/api/staff/ack', requireStaff, (req, res) => {
  const weekStart = normaliseWeek(req.body?.weekStart, readState().state);
  db.prepare(
    `INSERT INTO acknowledgements (employee_id, week_start, at) VALUES (?, ?, ?)
     ON CONFLICT(employee_id, week_start) DO UPDATE SET at = excluded.at`,
  ).run(req.employee.id, weekStart, nowIso());
  res.json({ ok: true, weekStart, at: nowIso() });
});

app.post('/api/staff/leave', requireStaff, async (req, res, next) => {
  try {
    const start = String(req.body?.start || '');
    const end = String(req.body?.end || '');
    const note = String(req.body?.note || '').slice(0, 400);
    if (!dateOnly(start) || !dateOnly(end) || end < start) {
      return res.status(400).json({ error: 'Choose a valid first and last day off.' });
    }
    if (start > addDays(todayIso(), 365) || end > addDays(todayIso(), 400)) {
      return res.status(400).json({ error: 'Requests can be up to a year ahead.' });
    }

    const result = await withStateLock(() => {
      const { state, revision } = readState();
      if (!state) throw Object.assign(new Error('The schedule is not set up yet.'), { status: 404 });
      const employee = state.employees.find((item) => item.id === req.employee.id);
      if (!employee) throw Object.assign(new Error('Your staff record is no longer active.'), { status: 401 });
      const request = {
        id: uid('req'),
        employeeId: employee.id,
        start,
        end,
        note,
        status: 'pending',
        createdAt: nowIso(),
      };
      const next = { ...state, requests: [...state.requests, request] };
      const saved = saveStateUnlocked(next, revision, {
        id: employee.id,
        name: employee.name,
        role: 'staff',
      });
      return { request, revision: saved.revision };
    });
    res.json({ ok: true, request: result.request, revision: result.revision });
  } catch (error) {
    next(error);
  }
});

app.post('/api/staff/extra', requireStaff, async (req, res, next) => {
  try {
    const date = String(req.body?.date || '');
    const start = String(req.body?.start || '');
    const end = String(req.body?.end || '');
    const note = String(req.body?.note || '').slice(0, 400);
    if (!dateOnly(date) || !/^\d{2}:\d{2}$/.test(start) || !/^\d{2}:\d{2}$/.test(end) || end <= start) {
      return res.status(400).json({ error: 'Choose a valid date and time window.' });
    }

    const repeat = req.body?.repeat === 'weekly' ? 'weekly' : 'once';
    let weekdays = [];
    let until = '';
    if (repeat === 'weekly') {
      const days = Array.isArray(req.body?.weekdays) ? req.body.weekdays : [];
      weekdays = [...new Set(days.map(Number).filter((day) => Number.isInteger(day) && day >= 0 && day <= 6))].sort(
        (a, b) => a - b,
      );
      until = String(req.body?.until || '');
      if (!weekdays.length) {
        return res.status(400).json({ error: 'Choose at least one day of the week.' });
      }
      if (!dateOnly(until) || until < date) {
        return res.status(400).json({ error: 'Choose a last day on or after the first date.' });
      }
      if (until > addDays(date, 366)) {
        return res.status(400).json({ error: 'Repeating availability can run for up to a year.' });
      }
    }

    const result = await withStateLock(() => {
      const { state, revision } = readState();
      if (!state) throw Object.assign(new Error('The schedule is not set up yet.'), { status: 404 });
      const employee = state.employees.find((item) => item.id === req.employee.id);
      if (!employee) throw Object.assign(new Error('Your staff record is no longer active.'), { status: 401 });
      const block = {
        id: uid('extra'),
        date,
        start,
        end,
        note: note || undefined,
        ...(repeat === 'weekly' ? { repeat: 'weekly', weekdays, until } : {}),
      };
      const next = {
        ...state,
        employees: state.employees.map((item) =>
          item.id === employee.id ? { ...item, extra: [...(item.extra || []), block] } : item,
        ),
      };
      const saved = saveStateUnlocked(next, revision, {
        id: employee.id,
        name: employee.name,
        role: 'staff',
      });
      return { block, revision: saved.revision };
    });
    res.json({ ok: true, block: result.block, revision: result.revision });
  } catch (error) {
    next(error);
  }
});

/* ------------------------------------------------------------------ */
/* shift trades                                                        */
/* ------------------------------------------------------------------ */

const TRADE_MIN_HOURS = 48;
const TRADE_ALERT_HOURS = 24;

function tradeHoursAway(date, start) {
  const at = new Date(`${date}T${start}:00`);
  return (at.getTime() - Date.now()) / 3600000;
}

function tradeRow(id) {
  return db.prepare('SELECT * FROM trades WHERE id = ?').get(String(id || '')) || null;
}

function tradeRowByToken(token) {
  return db.prepare('SELECT * FROM trades WHERE token = ?').get(String(token || '')) || null;
}

function tradeView(row, state) {
  const template = state?.templates?.find((item) => item.id === row.template_id);
  const location = state?.locations?.find((item) => item.id === row.location_id);
  const poster = state?.employees?.find((item) => item.id === row.employee_id);
  const claimer = row.claimed_by
    ? state?.employees?.find((item) => item.id === row.claimed_by)
    : null;
  const hours = tradeHoursAway(row.date, row.start);
  const requires = template?.requires || [];
  const builtInNames = {
    'food-handlers': 'Food handlers permit',
    alcohol: 'Alcohol / bar service',
    'first-aid': 'First aid',
    pool: 'Pool / lifeguard',
  };
  const customNames = new Map(
    (Array.isArray(state?.certifications) ? state.certifications : []).map((cert) => [
      cert.id,
      cert.name,
    ]),
  );
  return {
    id: row.id,
    token: row.token,
    assignmentId: row.assignment_id,
    weekStart: row.week_start,
    date: row.date,
    start: row.start,
    end: row.end,
    role: row.role,
    label: row.label || template?.label || row.role,
    locationId: row.location_id,
    locationName: location?.name || '',
    poster: poster
      ? { id: poster.id, name: poster.name, displayName: displayName(poster.name) }
      : null,
    claimer: claimer
      ? { id: claimer.id, name: claimer.name, displayName: displayName(claimer.name) }
      : null,
    status: row.status,
    note: row.note || '',
    createdAt: row.created_at,
    claimedAt: row.claimed_at || null,
    hoursAway: Math.round(hours * 10) / 10,
    atRisk: row.status === 'open' && hours <= TRADE_ALERT_HOURS && hours > 0,
    requires,
    requireNames: requires.map(
      (id) => customNames.get(id) || builtInNames[id] || id.replace(/[-_]+/g, ' '),
    ),
  };
}

function tradeLink(req, token) {
  const origin = `${useSecureCookie(req) ? 'https' : 'http'}://${req.headers.host}`;
  return `${origin}/trade/${token}`;
}

/** Anything whose start time has passed can no longer be picked up. */
function expireOpenTrades() {
  const rows = db
    .prepare("SELECT id, date, start FROM trades WHERE status = 'open'")
    .all();
  const expire = db.prepare(
    "UPDATE trades SET status = 'expired', cancelled_at = ? WHERE id = ?",
  );
  for (const row of rows) {
    if (tradeHoursAway(row.date, row.start) <= 0) expire.run(nowIso(), row.id);
  }
}

function ensureTradeAlerts(state) {
  if (!state) return;
  const rows = db.prepare("SELECT * FROM trades WHERE status = 'open'").all();
  for (const row of rows) {
    const hours = tradeHoursAway(row.date, row.start);
    if (!(hours > 0 && hours <= TRADE_ALERT_HOURS)) continue;
    const already = db
      .prepare("SELECT id FROM notifications WHERE trade_id = ? AND kind = 'trade-alert'")
      .get(row.id);
    if (already) continue;
    const poster = state.employees.find((item) => item.id === row.employee_id);
    notify(
      'trade-alert',
      'Shift still not covered',
      `${poster?.name || 'A team member'}'s ${row.date} ${row.start}–${row.end} shift is still open with under ${TRADE_ALERT_HOURS} hours to go.`,
      row.id,
    );
  }
}

function minutesOf(time) {
  const [hour, minute] = String(time || '0:0').split(':').map(Number);
  return (Number(hour) || 0) * 60 + (Number(minute) || 0);
}

/** A shift as absolute minutes; a finish before the start runs past midnight. */
function shiftSpan(date, start, end) {
  const day = Math.round(new Date(`${date}T00:00:00.000Z`).getTime() / 60000);
  const from = day + minutesOf(start);
  let to = day + minutesOf(end);
  if (to <= from) to += 24 * 60;
  return [from, to];
}

/** True when two shifts overlap, including an overnight shift running into the next day. */
function shiftsOverlap(a, b) {
  const [a1, a2] = shiftSpan(a.date, a.start, a.end);
  const [b1, b2] = shiftSpan(b.date, b.start, b.end);
  return a1 < b2 && b1 < a2;
}

function shiftMinutes(item) {
  const [from, to] = shiftSpan(item.date, item.start, item.end);
  return to - from;
}

app.get('/api/staff/trades', requireStaff, (req, res) => {
  const { state } = readState();
  if (!state) return res.json({ trades: [], settings: getSettings(), minHours: TRADE_MIN_HOURS });
  expireOpenTrades();
  const employee = state.employees.find((item) => item.id === req.employee.id);
  const locationIds = new Set(employee?.locationIds || []);
  const rows = db
    .prepare(
      `SELECT * FROM trades
       WHERE employee_id = ? OR (status = 'open' AND location_id IN (${[...locationIds]
         .map(() => '?')
         .join(',') || "''"}))
       ORDER BY created_at DESC LIMIT 100`,
    )
    .all(employee?.id || '', ...[...locationIds]);
  const trades = rows.map((row) => {
    const view = tradeView(row, state);
    // A trade link belongs to the person offering the shift; everyone else
    // needs it sent to them directly.
    if (row.employee_id !== employee?.id) delete view.token;
    return view;
  });
  res.json({ trades, settings: getSettings(), minHours: TRADE_MIN_HOURS });
});

app.post('/api/staff/trades', requireStaff, async (req, res, next) => {
  try {
    if (!getSettings().tradesEnabled) {
      return res.status(403).json({ error: 'Shift trading is switched off by your manager.' });
    }
    const assignmentId = String(req.body?.assignmentId || '');
    const note = String(req.body?.note || '').slice(0, 300);
    const result = await withStateLock(() => {
      const { state } = readState();
      if (!state) throw Object.assign(new Error('The schedule is not set up yet.'), { status: 404 });
      const employee = state.employees.find((item) => item.id === req.employee.id);
      if (!employee) throw Object.assign(new Error('Your staff record is no longer active.'), { status: 401 });

      let week = '';
      let assignment = null;
      for (const [key, plan] of Object.entries(state.plans)) {
        const match = plan.assignments.find(
          (item) =>
            item.id === assignmentId &&
            item.employeeId === employee.id &&
            hotelPublished(plan, item.locationId),
        );
        if (match) {
          week = key;
          assignment = match;
          break;
        }
      }
      if (!assignment) {
        throw Object.assign(
          new Error('That shift is not on a published rota for you any more.'),
          { status: 404 },
        );
      }
      if (tradeHoursAway(assignment.date, assignment.start) < TRADE_MIN_HOURS) {
        throw Object.assign(
          new Error(`Shifts can only be offered at least ${TRADE_MIN_HOURS} hours before they start.`),
          { status: 400 },
        );
      }
      const existing = db
        .prepare("SELECT id FROM trades WHERE assignment_id = ? AND status IN ('open', 'claimed')")
        .get(assignmentId);
      if (existing) {
        throw Object.assign(new Error('That shift is already on the trade board.'), { status: 409 });
      }

      const id = uid('trd');
      const token = randomToken();
      const template = state.templates.find((item) => item.id === assignment.templateId);
      db.prepare(
        `INSERT INTO trades (id, token, assignment_id, week_start, employee_id, location_id, date, start, end, role, template_id, label, note, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
      ).run(
        id,
        token,
        assignment.id,
        week,
        employee.id,
        assignment.locationId,
        assignment.date,
        assignment.start,
        assignment.end,
        assignment.role,
        assignment.templateId,
        template?.label || assignment.role,
        note || null,
        nowIso(),
      );
      notify(
        'trade-open',
        'Shift offered for trade',
        `${employee.name} put ${assignment.date} ${assignment.start}–${assignment.end} (${template?.label || assignment.role}) up for trade.`,
        id,
      );
      audit(
        { id: employee.id, name: employee.name, role: 'staff' },
        'trade-open',
        `Offered ${assignment.date} ${assignment.start}–${assignment.end} for trade.`,
        week,
        null,
        [assignment.locationId],
      );
      return { trade: tradeView(tradeRow(id), state), link: tradeLink(req, token) };
    });
    res.json({ ok: true, ...result });
  } catch (error) {
    next(error);
  }
});

app.post('/api/staff/trades/:id/cancel', requireStaff, (req, res) => {
  const row = tradeRow(req.params.id);
  if (!row) return res.status(404).json({ error: 'That trade was not found.' });
  if (row.employee_id !== req.employee.id) {
    return res.status(403).json({ error: 'That is not your shift.' });
  }
  if (row.status !== 'open') {
    return res.status(409).json({ error: 'That trade is no longer open.' });
  }
  db.prepare("UPDATE trades SET status = 'cancelled', cancelled_at = ? WHERE id = ?").run(
    nowIso(),
    row.id,
  );
  notify(
    'trade-cancelled',
    'Shift trade withdrawn',
    `${req.employee.name} withdrew the ${row.date} ${row.start}–${row.end} shift from the trade board.`,
    row.id,
  );
  audit(
    { id: req.employee.id, name: req.employee.name, role: 'staff' },
    'trade-cancel',
    `Withdrew ${row.date} ${row.start}–${row.end} from the trade board.`,
    row.week_start,
    null,
    [row.location_id],
  );
  res.json({ ok: true });
});

app.get('/api/trade/:token', (req, res) => {
  const row = tradeRowByToken(req.params.token);
  if (!row) return res.status(404).json({ error: 'That trade link is not valid.' });
  const { state } = readState();
  if (!state) return res.status(404).json({ error: 'The schedule is not set up yet.' });
  if (row.status === 'open' && tradeHoursAway(row.date, row.start) <= 0) {
    db.prepare("UPDATE trades SET status = 'expired', cancelled_at = ? WHERE id = ?").run(
      nowIso(),
      row.id,
    );
    row.status = 'expired';
  }
  ensureAccessRows(state);
  const staff = state.employees
    .filter((employee) => employee.locationIds.includes(row.location_id))
    .map((employee) => {
      const access = accessRow(employee.id);
      return access && access.active && access.pin_hash
        ? { id: employee.id, displayName: displayName(employee.name) }
        : null;
    })
    .filter(Boolean)
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
  res.json({
    trade: tradeView(row, state),
    staff,
    settings: getSettings(),
    minHours: TRADE_MIN_HOURS,
  });
});

app.post('/api/trade/:token/claim', async (req, res, next) => {
  try {
    if (!getSettings().tradesEnabled) {
      return res.status(403).json({ error: 'Shift trading is switched off by the manager.' });
    }
    let employeeId = '';
    const session = readSession(req, 'staff');
    if (session) {
      employeeId = session.subject_id;
    } else {
      employeeId = String(req.body?.employeeId || '');
      const pin = String(req.body?.pin || '');
      const access = accessRow(employeeId);
      const key = attemptKey(req, `pin:${employeeId}`);
      if (isLocked(key)) return lockMessage(res);
      if (
        !employeeId ||
        !access ||
        !access.active ||
        !access.pin_hash ||
        !verifySecret(pin, access.pin_hash, access.pin_salt)
      ) {
        noteFailure(key, 5, 15);
        return res.status(401).json({ error: 'That PIN did not work. Check the digits and try again.' });
      }
      clearFailures(key);
    }

    const result = await withStateLock(() => {
      const row = tradeRowByToken(req.params.token);
      if (!row) throw Object.assign(new Error('That trade link is not valid.'), { status: 404 });
      if (row.status === 'claimed') {
        throw Object.assign(new Error('Someone else has already picked up this shift.'), {
          status: 409,
        });
      }
      if (row.status !== 'open') {
        throw Object.assign(new Error('This shift is no longer available.'), { status: 409 });
      }
      const { state, revision } = readState();
      if (!state) throw Object.assign(new Error('The schedule is not set up yet.'), { status: 404 });
      const claimer = state.employees.find((item) => item.id === employeeId);
      if (!claimer) {
        throw Object.assign(new Error('Your staff record is no longer active.'), { status: 401 });
      }
      if (claimer.id === row.employee_id) {
        throw Object.assign(new Error('That is your own shift.'), { status: 400 });
      }
      if (!claimer.locationIds.includes(row.location_id)) {
        throw Object.assign(new Error('You do not work at this hotel.'), { status: 400 });
      }
      if (!claimer.roles.includes(row.role)) {
        throw Object.assign(new Error('This shift needs a different role.'), { status: 400 });
      }
      const template = state.templates.find((item) => item.id === row.template_id);
      const requires = template?.requires || [];
      if (requires.some((cert) => !(claimer.certifications || []).includes(cert))) {
        throw Object.assign(
          new Error('You do not hold the certificate this shift requires.'),
          { status: 400 },
        );
      }
      const onLeave = state.requests.some(
        (request) =>
          request.status === 'approved' &&
          request.employeeId === claimer.id &&
          row.date >= request.start &&
          row.date <= request.end,
      );
      if (onLeave) {
        throw Object.assign(new Error('You are on approved leave that day.'), { status: 400 });
      }
      if (claimer.terminationDate && row.date > claimer.terminationDate) {
        throw Object.assign(new Error('You are not on the rota on that date.'), { status: 400 });
      }
      const plan = state.plans[row.week_start];
      const assignment = plan?.assignments.find((item) => item.id === row.assignment_id);
      if (
        !plan ||
        !assignment ||
        !hotelPublished(plan, assignment.locationId) ||
        assignment.employeeId !== row.employee_id
      ) {
        db.prepare("UPDATE trades SET status = 'expired', cancelled_at = ? WHERE id = ?").run(
          nowIso(),
          row.id,
        );
        throw Object.assign(
          new Error('That shift has already changed on the rota. Ask your manager.'),
          { status: 409 },
        );
      }
      // Check every published week, so an overnight shift on the last night of
      // the week before is caught too.
      const theirShifts = Object.values(state.plans)
        .filter(Boolean)
        .flatMap((item) =>
          (item.assignments || []).filter((shift) => hotelPublished(item, shift.locationId)),
        )
        .filter((item) => item.employeeId === claimer.id);
      if (theirShifts.some((item) => shiftsOverlap(item, row))) {
        throw Object.assign(new Error('You already have a shift at that time.'), { status: 409 });
      }
      // Picking up a shift must not push someone past their weekly maximum.
      const weekMinutes = plan.assignments
        .filter((item) => item.employeeId === claimer.id)
        .reduce((sum, item) => sum + shiftMinutes(item), 0);
      const maxHours = Number(claimer.maxHours);
      if (Number.isFinite(maxHours) && maxHours > 0 && weekMinutes + shiftMinutes(row) > maxHours * 60) {
        throw Object.assign(
          new Error('Taking this shift would put you over your weekly hours. Ask your manager.'),
          { status: 409 },
        );
      }

      const poster = state.employees.find((item) => item.id === row.employee_id);
      const next = {
        ...state,
        plans: {
          ...state.plans,
          [row.week_start]: {
            ...plan,
            assignments: plan.assignments.map((item) =>
              item.id === row.assignment_id
                ? {
                    ...item,
                    employeeId: claimer.id,
                    source: 'manual',
                    tags: [...new Set([...item.tags, 'traded'])],
                    note: `Traded from ${poster?.name || 'a colleague'}`,
                  }
                : item,
            ),
          },
        },
      };
      const saved = saveStateUnlocked(next, revision, {
        id: claimer.id,
        name: claimer.name,
        role: 'staff',
      });
      db.prepare(
        "UPDATE trades SET status = 'claimed', claimed_by = ?, claimed_at = ? WHERE id = ?",
      ).run(claimer.id, nowIso(), row.id);
      notify(
        'trade-claimed',
        'Shift trade confirmed',
        `${claimer.name} picked up ${row.date} ${row.start}–${row.end} from ${poster?.name || 'a colleague'}.`,
        row.id,
      );
      return {
        trade: tradeView(tradeRow(row.id), state),
        revision: saved.revision,
        employee: { id: claimer.id, displayName: displayName(claimer.name) },
      };
    });
    res.json({ ok: true, ...result });
  } catch (error) {
    next(error);
  }
});

app.get('/api/trades', requireManager, (req, res) => {
  const { state } = readState();
  if (!state) return res.json({ trades: [], settings: getSettings() });
  expireOpenTrades();
  const scope = managerScope(req.manager);
  const rows = db
    .prepare('SELECT * FROM trades ORDER BY created_at DESC LIMIT 500')
    .all()
    .filter((row) => !scope || scope.has(row.location_id))
    .slice(0, 200);
  const trades = rows.map((row) => tradeView(row, state));
  ensureTradeAlerts(state);
  res.json({
    trades,
    settings: getSettings(),
    notifications: listNotifications(req.manager),
    minHours: TRADE_MIN_HOURS,
  });
});

app.post('/api/trades/:id/cancel', requireManager, (req, res) => {
  const row = tradeRow(req.params.id);
  const scope = managerScope(req.manager);
  if (!row || (scope && !scope.has(row.location_id))) {
    return res.status(404).json({ error: 'That trade was not found.' });
  }
  if (row.status !== 'open' && row.status !== 'claimed') {
    return res.status(409).json({ error: 'That trade is already closed.' });
  }
  db.prepare("UPDATE trades SET status = 'cancelled', cancelled_at = ? WHERE id = ?").run(
    nowIso(),
    row.id,
  );
  notify(
    'trade-cancelled',
    'Shift trade cancelled',
    `${req.manager.name} cancelled the ${row.date} ${row.start}–${row.end} trade.`,
    row.id,
  );
  audit(
    { id: req.manager.id, name: req.manager.name, role: 'manager' },
    'trade-cancel',
    `Cancelled the ${row.date} ${row.start}–${row.end} trade.`,
    row.week_start,
    null,
    [row.location_id],
  );
  res.json({ ok: true });
});

app.put('/api/trades/settings', requireManager, (req, res) => {
  if (!managesAllHotels(req.manager)) {
    return res.status(403).json({ error: 'Only an all-hotels manager can change this setting.' });
  }
  const settings = saveSettings({ ...getSettings(), tradesEnabled: Boolean(req.body?.enabled) });
  audit(
    { id: req.manager.id, name: req.manager.name, role: 'manager' },
    'settings',
    `Shift trading ${settings.tradesEnabled ? 'switched on' : 'switched off'}.`,
  );
  res.json({ ok: true, settings });
});

/* ------------------------------------------------------------------ */
/* manager notifications and activity                                  */
/* ------------------------------------------------------------------ */

app.get('/api/notifications', requireManager, (req, res) => {
  ensureTradeAlerts(readState().state);
  res.json(listNotifications(req.manager));
});

app.post('/api/notifications/read', requireManager, (req, res) => {
  const ids = Array.isArray(req.body?.ids)
    ? req.body.ids.map(String)
    : db.prepare('SELECT id FROM notifications').all().map((row) => row.id);
  const insert = db.prepare(
    'INSERT OR IGNORE INTO notification_reads (manager_id, notification_id, at) VALUES (?, ?, ?)',
  );
  for (const id of ids) insert.run(req.manager.id, id, nowIso());
  res.json({ ok: true, ...listNotifications(req.manager) });
});

app.get('/api/activity', requireManager, (req, res) => {
  const limit = Math.min(300, Math.max(1, Number(req.query.limit) || 120));
  const scope = managerScope(req.manager);
  const rows = scope
    ? db
        .prepare('SELECT * FROM audit_log ORDER BY at DESC LIMIT 3000')
        .all()
        // Limited managers see their own actions and entries about their hotels.
        .filter((row) => {
          if (row.actor_id === req.manager.id) return true;
          try {
            const ids = JSON.parse(row.location_ids || 'null');
            return Array.isArray(ids) && ids.some((id) => scope.has(id));
          } catch {
            return false;
          }
        })
        .slice(0, limit)
    : db.prepare('SELECT * FROM audit_log ORDER BY at DESC LIMIT ?').all(limit);
  res.json({
    items: rows.map((row) => ({
      id: row.id,
      at: row.at,
      actor: row.actor,
      role: row.actor_role,
      action: row.action,
      summary: row.summary,
      weekStart: row.week_start || null,
    })),
  });
});

/* ------------------------------------------------------------------ */
/* manager accounts                                                    */
/* ------------------------------------------------------------------ */

function managerLastSeen(managerId) {
  const row = db
    .prepare(
      "SELECT MAX(last_seen_at) AS at FROM sessions WHERE role = 'manager' AND subject_id = ? AND revoked_at IS NULL",
    )
    .get(managerId);
  return row?.at || null;
}

app.get('/api/managers', requireManager, (req, res) => {
  const { state } = readState();
  // A manager limited to some hotels only sees their own account.
  const rows = db
    .prepare('SELECT * FROM managers ORDER BY created_at')
    .all()
    .filter((row) => managesAllHotels(req.manager) || row.id === req.manager.id);
  const scope = managerScope(req.manager);
  res.json({
    managers: rows.map((row) => ({
      ...publicManager(row, state),
      isYou: row.id === req.manager.id,
      lastSeen: managerLastSeen(row.id),
    })),
    locations: (state?.locations || []).filter((location) => !scope || scope.has(location.id)),
  });
});

app.post('/api/managers', requireManager, (req, res, next) => {
  try {
    // A manager limited to some hotels must not be able to mint an all-hotel account.
    if (!managesAllHotels(req.manager)) {
      return res.status(403).json({ error: 'Only an all-hotels manager can add manager accounts.' });
    }
    const name = String(req.body?.name || '').trim();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const locationIds = Array.isArray(req.body?.locationIds)
      ? [...new Set(req.body.locationIds.map(String))]
      : [];
    if (!name) return res.status(400).json({ error: 'Enter their name.' });
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      return res.status(400).json({ error: 'Enter a valid email address.' });
    }
    if (password.length < 8) {
      return res.status(400).json({ error: 'Use a password of at least 8 characters.' });
    }
    const { hash, salt } = hashSecret(password);
    const id = uid('mgr');
    try {
      db.prepare(
        'INSERT INTO managers (id, name, email, password_hash, password_salt, created_at, active, location_ids) VALUES (?, ?, ?, ?, ?, ?, 1, ?)',
      ).run(id, name, email, hash, salt, nowIso(), JSON.stringify(locationIds));
    } catch {
      return res.status(409).json({ error: 'That email already has a manager account.' });
    }
    audit(
      { id: req.manager.id, name: req.manager.name, role: 'manager' },
      'manager-add',
      `Added manager account for ${name} (${email}).`,
    );
    const { state } = readState();
    res.json({ ok: true, manager: publicManager(db.prepare('SELECT * FROM managers WHERE id = ?').get(id), state) });
  } catch (error) {
    next(error);
  }
});

app.patch('/api/managers/:id', requireManager, (req, res, next) => {
  try {
    const row = db.prepare('SELECT * FROM managers WHERE id = ?').get(String(req.params.id));
    if (!row) return res.status(404).json({ error: 'That manager account was not found.' });
    // A hotel-limited manager may only change their own name or password, never
    // someone else's account (that would let them take over the owner's login),
    // nor widen their own hotels.
    if (!managesAllHotels(req.manager)) {
      if (row.id !== req.manager.id) {
        return res.status(403).json({ error: 'Only an all-hotels manager can change other manager accounts.' });
      }
      if (req.body?.locationIds !== undefined || req.body?.active !== undefined) {
        return res.status(403).json({ error: 'Ask an all-hotels manager to change your hotels.' });
      }
    }
    const active =
      req.body?.active === undefined ? row.active !== 0 : Boolean(req.body.active);
    if (!active && row.id === req.manager.id) {
      return res.status(400).json({ error: 'You cannot turn off your own account.' });
    }
    if (!active) {
      const others = Number(
        db.prepare('SELECT COUNT(*) AS c FROM managers WHERE active = 1 AND id != ?').get(row.id).c,
      );
      if (others === 0) {
        return res.status(400).json({ error: 'Keep at least one active manager account.' });
      }
    }
    const name = req.body?.name === undefined ? row.name : String(req.body.name).trim();
    if (!name) return res.status(400).json({ error: 'Enter their name.' });
    const locationIds =
      req.body?.locationIds === undefined
        ? managerLocationIds(row)
        : [...new Set((Array.isArray(req.body.locationIds) ? req.body.locationIds : []).map(String))];
    const password = String(req.body?.password || '');
    if (password && password.length < 8) {
      return res.status(400).json({ error: 'Use a password of at least 8 characters.' });
    }
    // Keep at least one active all-hotels manager, or nobody could manage accounts.
    if (managesAllHotels(row) && row.active !== 0 && (!active || locationIds.length > 0)) {
      const otherOwners = db
        .prepare('SELECT * FROM managers WHERE active = 1 AND id != ?')
        .all(row.id)
        .filter(managesAllHotels).length;
      if (otherOwners === 0) {
        return res.status(400).json({ error: 'Keep at least one active manager who covers all hotels.' });
      }
    }

    if (password) {
      const { hash, salt } = hashSecret(password);
      db.prepare(
        'UPDATE managers SET name = ?, active = ?, location_ids = ?, password_hash = ?, password_salt = ? WHERE id = ?',
      ).run(name, active ? 1 : 0, JSON.stringify(locationIds), hash, salt, row.id);
      db.prepare(
        "UPDATE sessions SET revoked_at = ? WHERE role = 'manager' AND subject_id = ? AND revoked_at IS NULL",
      ).run(nowIso(), row.id);
      if (row.id === req.manager.id) {
        const token = createSession('manager', row.id, managerSessionDays, req, res);
        res.locals.refreshedToken = token;
      }
    } else {
      db.prepare('UPDATE managers SET name = ?, active = ?, location_ids = ? WHERE id = ?').run(
        name,
        active ? 1 : 0,
        JSON.stringify(locationIds),
        row.id,
      );
    }
    if (!active) {
      db.prepare(
        "UPDATE sessions SET revoked_at = ? WHERE role = 'manager' AND subject_id = ? AND revoked_at IS NULL",
      ).run(nowIso(), row.id);
    }
    audit(
      { id: req.manager.id, name: req.manager.name, role: 'manager' },
      'manager-update',
      `Updated manager account for ${name}${password ? ' (new password)' : ''}${active ? '' : ' — turned off'}.`,
    );
    const { state } = readState();
    res.json({
      ok: true,
      token: res.locals.refreshedToken || undefined,
      manager: publicManager(db.prepare('SELECT * FROM managers WHERE id = ?').get(row.id), state),
    });
  } catch (error) {
    next(error);
  }
});

/* ------------------------------------------------------------------ */
/* manager access dashboard                                            */
/* ------------------------------------------------------------------ */

app.get('/api/access/cycles', requireManager, (req, res) => {
  const { state } = readState();
  if (!state) return res.json({ cycles: [] });
  ensureCycles(state);
  const scope = managerScope(req.manager);
  const cycles = state.locations.filter((location) => !scope || scope.has(location.id)).map((location) => {
    const cycle = currentCycle(location.id);
    return {
      locationId: location.id,
      locationName: location.name,
      color: location.color,
      token: cycle.token,
      endsAt: cycle.ends_at,
    };
  });
  res.json({ cycles });
});

app.get('/api/access', requireManager, (req, res) => {
  const { state } = readState();
  if (!state) {
    return res.json({
      ready: false,
      weekStart: normaliseWeek(req.query.week, null),
      cycles: [],
      staff: [],
      settings: getSettings(),
    });
  }
  ensureAccessRows(state);
  ensureCycles(state);

  const weekStart = normaliseWeek(req.query.week, state);
  const weekEnd = addDays(weekStart, 6);
  const plan = state.plans[weekStart];
  const assignments = plan?.assignments || [];
  const checkinRows = db
    .prepare('SELECT * FROM checkins WHERE week_start = ?')
    .all(weekStart);
  const checkins = new Map(checkinRows.map((row) => [row.employee_id, row]));
  const ackRows = db
    .prepare('SELECT * FROM acknowledgements WHERE week_start = ?')
    .all(weekStart);
  const acks = new Set(ackRows.map((row) => row.employee_id));
  const sessionRows = db
    .prepare(
      `SELECT subject_id, COUNT(*) AS count, MAX(last_seen_at) AS last_seen
       FROM sessions WHERE role = 'staff' AND revoked_at IS NULL AND expires_at > ?
       GROUP BY subject_id`,
    )
    .all(nowIso());
  const sessions = new Map(sessionRows.map((row) => [row.subject_id, row]));
  const lastSeenRows = db
    .prepare('SELECT employee_id, MAX(last_seen_at) AS last_seen FROM checkins GROUP BY employee_id')
    .all();
  const lastSeen = new Map(lastSeenRows.map((row) => [row.employee_id, row.last_seen]));

  const scope = managerScope(req.manager);
  const staff = state.employees.filter((employee) => employeeVisible(scope, employee)).map((employee) => {
    const access = accessRow(employee.id) || { active: 0, pin_hash: null, access_until: null };
    const days = new Set(
      assignments
        .filter((assignment) => assignment.employeeId === employee.id)
        .map((assignment) => assignment.date),
    );
    const leaveRanges = state.requests.filter(
      (request) =>
        request.employeeId === employee.id &&
        request.status === 'approved' &&
        request.start <= weekEnd &&
        request.end >= weekStart,
    );
    const onLeave = leaveRanges.length > 0;
    // Someone with a Monday shift and approved leave Thu–Fri still needs to see
    // that Monday shift. Only people away for the whole week are excluded from
    // the "not viewed" nudge.
    const fullyOnLeave = Array.from({ length: 7 }, (_, offset) => addDays(weekStart, offset)).every(
      (date) => leaveRanges.some((range) => date >= range.start && date <= range.end),
    );
    const checkin = checkins.get(employee.id);
    const viewed = Boolean(checkin);
    const session = sessions.get(employee.id);
    const active = Boolean(access.active);
    let status = 'not-viewed';
    if (!active) status = 'inactive';
    else if (fullyOnLeave) status = 'on-leave';
    else if (days.size === 0) status = 'not-scheduled';
    else if (viewed) status = 'viewed';

    const seenCandidates = [session?.last_seen, lastSeen.get(employee.id), checkin?.last_seen_at]
      .filter(Boolean)
      .sort();

    return {
      employeeId: employee.id,
      name: employee.name,
      displayName: displayName(employee.name),
      active,
      pinSet: Boolean(access.pin_hash),
      accessUntil: access.access_until || null,
      locations: state.locations
        .filter(
          (location) =>
            employee.locationIds.includes(location.id) && (!scope || scope.has(location.id)),
        )
        .map((location) => ({ id: location.id, name: location.name, color: location.color })),
      scheduledDays: days.size,
      onLeave,
      viewed,
      acknowledged: acks.has(employee.id),
      lastSeen: seenCandidates.length ? seenCandidates[seenCandidates.length - 1] : null,
      sessions: Number(session?.count || 0),
      status,
    };
  });

  const cycles = state.locations.filter((location) => !scope || scope.has(location.id)).map((location) => {
    const cycle = currentCycle(location.id);
    return {
      locationId: location.id,
      locationName: location.name,
      color: location.color,
      token: cycle.token,
      endsAt: cycle.ends_at,
    };
  });

  res.json({
    ready: true,
    weekStart,
    weekEnd,
    // Published for at least one of the hotels this manager looks after.
    published: state.locations
      .filter((location) => !scope || scope.has(location.id))
      .some((location) => hotelPublished(plan, location.id)),
    cycles,
    staff,
    settings: getSettings(),
  });
});

app.post('/api/access/cycle', requireManager, async (req, res, next) => {
  try {
    const locationId = String(req.body?.locationId || '');
    const result = await withStateLock(() => {
      const { state } = readState();
      if (!state) throw Object.assign(new Error('Set up the schedule first.'), { status: 404 });
      const location = state.locations.find((item) => item.id === locationId);
      const scope = managerScope(req.manager);
      if (!location || (scope && !scope.has(location.id))) {
        throw Object.assign(new Error('That hotel was not found.'), { status: 404 });
      }
      const cycle = rotateCycle(locationId);
      revokeSessionsForLocation(state, locationId);
      return {
        locationId,
        locationName: location.name,
        color: location.color,
        token: cycle.token,
        endsAt: cycle.ends_at,
      };
    });
    res.json({ ok: true, cycle: result });
  } catch (error) {
    next(error);
  }
});

app.post('/api/access/pins', requireManager, async (req, res, next) => {
  try {
    const pins = await withStateLock(() => {
      const { state } = readState();
      if (!state) throw Object.assign(new Error('Set up the schedule first.'), { status: 404 });
      ensureAccessRows(state);
      const out = [];
      const scope = managerScope(req.manager);
      for (const employee of state.employees) {
        if (!employeeVisible(scope, employee)) continue;
        const access = accessRow(employee.id);
        if (!access || !access.active || access.pin_hash) continue;
        const pin = generatePin(employee.id);
        clearEmployeePinFailures(employee.id);
        const accessUntil = fillAccessUntil(employee);
        out.push({
          employeeId: employee.id,
          name: employee.name,
          displayName: displayName(employee.name),
          pin,
          accessUntil,
        });
      }
      return out;
    });
    res.json({ ok: true, pins });
  } catch (error) {
    next(error);
  }
});

app.post('/api/access/employee/:id/pin', requireManager, async (req, res, next) => {
  try {
    const employeeId = String(req.params.id);
    const result = await withStateLock(() => {
      const { state } = readState();
      if (!state) throw Object.assign(new Error('Set up the schedule first.'), { status: 404 });
      const employee = state.employees.find((item) => item.id === employeeId);
      if (!employee || !employeeVisible(managerScope(req.manager), employee)) {
        throw Object.assign(new Error('That employee was not found.'), { status: 404 });
      }
      ensureAccessRows(state);
      const requested = req.body?.pin == null ? '' : String(req.body.pin).trim();
      const hasCustomPin = requested.length > 0;
      if (hasCustomPin && !/^\d{4,8}$/.test(requested)) {
        throw Object.assign(
          new Error('Use a PIN of 4 to 8 digits — usually the time-clock employee number.'),
          { status: 400 },
        );
      }
      if (hasCustomPin && activePinOwner(requested, employeeId)) {
        throw Object.assign(
          new Error('That PIN is already used by another active staff member. Choose a different one.'),
          { status: 409 },
        );
      }
      const pin = hasCustomPin ? requested : generatePin(employeeId);
      if (hasCustomPin) setPin(employeeId, pin);
      clearEmployeePinFailures(employeeId);
      revokeStaffSessions(employeeId);
      const accessUntil = fillAccessUntil(employee);
      return {
        employeeId,
        name: employee.name,
        displayName: displayName(employee.name),
        pin,
        accessUntil,
      };
    });
    res.json({ ok: true, ...result });
  } catch (error) {
    next(error);
  }
});

app.post('/api/access/employee/:id/active', requireManager, async (req, res, next) => {
  try {
    const employeeId = String(req.params.id);
    const active = Boolean(req.body?.active);
    const result = await withStateLock(() => {
      const { state } = readState();
      if (!state) throw Object.assign(new Error('Set up the schedule first.'), { status: 404 });
      const employee = state.employees.find((item) => item.id === employeeId);
      if (!employee || !employeeVisible(managerScope(req.manager), employee)) {
        throw Object.assign(new Error('That employee was not found.'), { status: 404 });
      }
      ensureAccessRows(state);
      db.prepare('UPDATE staff_access SET active = ? WHERE employee_id = ?').run(
        active ? 1 : 0,
        employeeId,
      );
      if (!active) revokeStaffSessions(employeeId);
      else clearEmployeePinFailures(employeeId);
      return { employeeId, active };
    });
    res.json({ ok: true, ...result });
  } catch (error) {
    next(error);
  }
});

app.post('/api/access/employee/:id/revoke', requireManager, (req, res) => {
  const employeeId = String(req.params.id);
  const employee = readState().state?.employees?.find((item) => item.id === employeeId);
  if (!employee || !employeeVisible(managerScope(req.manager), employee)) {
    return res.status(404).json({ error: 'That employee was not found.' });
  }
  revokeStaffSessions(employeeId);
  res.json({ ok: true, employeeId });
});

app.post('/api/access/employee/:id/extend', requireManager, async (req, res, next) => {
  try {
    const employeeId = String(req.params.id);
    const until = String(req.body?.until || '');
    if (!dateOnly(until)) return res.status(400).json({ error: 'Choose a valid date.' });
    const iso = endOfDatePlusDays(until, 0);
    const result = await withStateLock(() => {
      const { state } = readState();
      if (!state) throw Object.assign(new Error('Set up the schedule first.'), { status: 404 });
      const employee = state.employees.find((item) => item.id === employeeId);
      if (!employee || !employeeVisible(managerScope(req.manager), employee)) {
        throw Object.assign(new Error('That employee was not found.'), { status: 404 });
      }
      ensureAccessRows(state);
      // Set the cutoff exactly, so moving the date earlier ends access sooner
      // instead of leaving the previous, longer session running.
      db.prepare(
        `UPDATE sessions
         SET expires_at = ?
         WHERE role = 'staff' AND subject_id = ? AND revoked_at IS NULL`,
      ).run(iso, employeeId);
      db.prepare('UPDATE staff_access SET access_until = ? WHERE employee_id = ?').run(
        until,
        employeeId,
      );
      return { employeeId, until };
    });
    res.json({ ok: true, ...result });
  } catch (error) {
    next(error);
  }
});

app.put('/api/access/settings', requireManager, (req, res) => {
  if (!managesAllHotels(req.manager)) {
    return res.status(403).json({ error: 'Only an all-hotels manager can change these settings.' });
  }
  const settings = saveSettings({
    teamVisibility: req.body?.teamVisibility,
    requireAck: Boolean(req.body?.requireAck),
  });
  res.json({ ok: true, settings });
});

/* ------------------------------------------------------------------ */
/* production static files                                             */
/* ------------------------------------------------------------------ */

const dist = path.join(root, 'dist');
if (fs.existsSync(dist)) {
  app.use(express.static(dist, { index: false }));
  app.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api/')) return next();
    res.sendFile(path.join(dist, 'index.html'));
  });
}

app.use('/api', (req, res) => {
  res.status(404).json({ error: 'Not found.' });
});

app.use((error, req, res, _next) => {
  const status = Number(error.status) || 500;
  if (status >= 500) console.error('[server]', error);
  res.status(status).json({ error: error.message || 'Something went wrong.' });
});

app.listen(port, '0.0.0.0', () => {
  console.log(`Schedule server listening on http://0.0.0.0:${port}`);
  console.log(`Database: ${dataFile}`);
});
