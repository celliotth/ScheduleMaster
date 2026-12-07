import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Runs the real server against a throwaway database.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'schedulemaster-test-'));
const port = 18000 + Math.floor(Math.random() * 2000);
const base = `http://127.0.0.1:${port}`;
let server: ChildProcess;

function localIso(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function sundayOfThisWeek(): string {
  const d = new Date();
  d.setDate(d.getDate() - d.getDay());
  return localIso(d);
}

async function call(
  method: string,
  url: string,
  body?: unknown,
  token?: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; json: any }> {
  const res = await fetch(`${base}${url}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

before(async () => {
  server = spawn(process.execPath, ['server/index.mjs'], {
    env: { ...process.env, PORT: String(port), DATA_FILE: path.join(dir, 'data.sqlite') },
    stdio: 'ignore',
  });
  for (let i = 0; i < 100; i += 1) {
    try {
      await fetch(`${base}/api/auth/status`);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error('server did not start');
});

after(() => {
  server?.kill();
  fs.rmSync(dir, { recursive: true, force: true });
});

let ownerToken = '';
const week = sundayOfThisWeek();

test('staff see the published rota for a Sunday-start week', async () => {
  const setup = await call('POST', '/api/auth/setup', {
    name: 'Owner',
    email: 'owner@example.com',
    password: 'owner-password',
  });
  assert.equal(setup.status, 200);
  ownerToken = setup.json.token;

  const state = {
    companyName: 'Test Inn',
    rules: {},
    locations: [{ id: 'hotel', name: 'Test Inn', color: '#000', weekStartsOn: 0 }],
    employees: [
      {
        id: 'ann',
        name: 'Ann Lee',
        roles: ['front-desk'],
        locationIds: ['hotel'],
        targetHours: 40,
        maxHours: 40,
        availability: [],
        extra: [],
      },
    ],
    templates: [],
    requests: [],
    plans: {
      [week]: {
        weekStart: week,
        status: 'published',
        generatedAt: '',
        assignments: [
          {
            id: 'a1',
            date: week,
            employeeId: 'ann',
            locationId: 'hotel',
            role: 'front-desk',
            templateId: 'fd',
            start: '07:00',
            end: '15:00',
            source: 'published',
            tags: [],
          },
        ],
      },
    },
  };
  const saved = await call('PUT', '/api/state', { state, baseRevision: 0 }, ownerToken);
  assert.equal(saved.status, 200);

  const pin = await call('POST', '/api/access/employee/ann/pin', { pin: '4321' }, ownerToken);
  assert.equal(pin.status, 200);
  const cycles = await call('GET', '/api/access/cycles', undefined, ownerToken);
  const login = await call('POST', '/api/staff/login', {
    token: cycles.json.cycles[0].token,
    employeeId: 'ann',
    pin: '4321',
  });
  assert.equal(login.status, 200);

  const me = await call('GET', '/api/staff/me', undefined, login.json.token);
  assert.equal(me.status, 200);
  assert.equal(me.json.currentWeek, week);
  assert.deepEqual(
    me.json.assignments.map((a: { id: string }) => a.id),
    ['a1'],
  );

  // The manager's access dashboard reads the same week.
  const access = await call('GET', `/api/access?week=${week}`, undefined, ownerToken);
  assert.equal(access.json.weekStart, week);
  assert.equal(access.json.published, true);
  const ann = access.json.staff.find((s: { employeeId: string }) => s.employeeId === 'ann');
  assert.equal(ann.status, 'viewed');
});

test('a manager limited to one hotel cannot take over other manager accounts', async () => {
  const added = await call(
    'POST',
    '/api/managers',
    { name: 'Desk Lead', email: 'lead@example.com', password: 'lead-password', locationIds: ['hotel'] },
    ownerToken,
  );
  assert.equal(added.status, 200);
  const ownerId = (await call('GET', '/api/auth/status', undefined, ownerToken)).json.manager.id;
  const lead = await call('POST', '/api/auth/login', {
    email: 'lead@example.com',
    password: 'lead-password',
  });
  assert.equal(lead.status, 200);

  const takeover = await call('PATCH', `/api/managers/${ownerId}`, { password: 'hijacked!!' }, lead.json.token);
  assert.equal(takeover.status, 403);
  const widen = await call(
    'PATCH',
    `/api/managers/${lead.json.manager.id}`,
    { locationIds: [] },
    lead.json.token,
  );
  assert.equal(widen.status, 403);
  const mint = await call(
    'POST',
    '/api/managers',
    { name: 'X', email: 'x@example.com', password: 'xxxxxxxx', locationIds: [] },
    lead.json.token,
  );
  assert.equal(mint.status, 403);
  // Their own password is still theirs to change.
  const own = await call(
    'PATCH',
    `/api/managers/${lead.json.manager.id}`,
    { password: 'new-lead-password' },
    lead.json.token,
  );
  assert.equal(own.status, 200);
});

test('changes sent from another website are refused', async () => {
  const res = await call('POST', '/api/access/pins', {}, ownerToken, {
    origin: 'https://evil.example',
  });
  assert.equal(res.status, 403);
  const same = await call('POST', '/api/access/pins', {}, ownerToken, { origin: base });
  assert.equal(same.status, 200);
});

test('a manager limited to one hotel only sees and changes that hotel', async () => {
  const current = await call('GET', '/api/state', undefined, ownerToken);
  const person = (id: string, locationIds: string[]) => ({
    id,
    name: `${id} Person`,
    roles: ['front-desk'],
    locationIds,
    homeLocationId: locationIds[0],
    targetHours: 30,
    maxHours: 40,
    availability: [],
    extra: [],
  });
  const shift = (id: string, employeeId: string, locationId: string) => ({
    id,
    date: week,
    employeeId,
    locationId,
    role: 'front-desk',
    templateId: `fd-${locationId}`,
    start: '07:00',
    end: '15:00',
    source: 'auto',
    tags: [],
  });
  const full = {
    companyName: 'Two Hotels',
    rules: { noBackToBack: true },
    locations: [
      { id: 'lake', name: 'Lakeside', color: '#111', weekStartsOn: 0 },
      { id: 'harbor', name: 'Harbor', color: '#222', weekStartsOn: 0 },
    ],
    employees: [person('ann', ['lake']), person('bob', ['harbor']), person('sam', ['lake', 'harbor'])],
    templates: [
      { id: 'fd-lake', locationIds: ['lake'], label: 'Desk', role: 'front-desk', weekdays: [0], start: '07:00', end: '15:00', headcount: 1 },
      { id: 'fd-harbor', locationIds: ['harbor'], label: 'Desk', role: 'front-desk', weekdays: [0], start: '07:00', end: '15:00', headcount: 1 },
    ],
    requests: [
      { id: 'r-ann', employeeId: 'ann', start: week, end: week, note: '', status: 'pending', createdAt: '' },
      { id: 'r-bob', employeeId: 'bob', start: week, end: week, note: '', status: 'pending', createdAt: '' },
    ],
    plans: {
      [week]: {
        weekStart: week,
        status: 'review',
        generatedAt: '',
        assignments: [shift('s-lake', 'ann', 'lake'), shift('s-harbor', 'bob', 'harbor')],
      },
    },
  };
  const put = await call('PUT', '/api/state', { state: full, baseRevision: current.json.revision }, ownerToken);
  assert.equal(put.status, 200);

  const added = await call(
    'POST',
    '/api/managers',
    { name: 'Lake Lead', email: 'lake@example.com', password: 'lake-password', locationIds: ['lake'] },
    ownerToken,
  );
  assert.equal(added.status, 200);
  const lead = (await call('POST', '/api/auth/login', { email: 'lake@example.com', password: 'lake-password' })).json.token;

  // What they load.
  const view = await call('GET', '/api/state', undefined, lead);
  const seen = view.json.state;
  assert.deepEqual(seen.locations.map((l: { id: string }) => l.id), ['lake']);
  assert.deepEqual(seen.employees.map((e: { id: string }) => e.id), ['ann', 'sam']);
  assert.deepEqual(seen.employees.find((e: { id: string }) => e.id === 'sam').locationIds, ['lake']);
  assert.deepEqual(seen.templates.map((t: { id: string }) => t.id), ['fd-lake']);
  assert.deepEqual(seen.requests.map((r: { id: string }) => r.id), ['r-ann']);
  assert.deepEqual(seen.plans[week].assignments.map((a: { id: string }) => a.id), ['s-lake']);

  // What they try to change.
  const edited = structuredClone(seen);
  edited.companyName = 'Renamed';
  edited.rules = { noBackToBack: false };
  edited.employees = edited.employees
    .filter((e: { id: string }) => e.id !== 'sam')
    .map((e: { id: string; maxHours: number }) => (e.id === 'ann' ? { ...e, maxHours: 32 } : e));
  edited.employees.push(person('new', ['lake', 'harbor']));
  edited.plans[week].assignments = [
    shift('s-lake-2', 'new', 'lake'),
    shift('sneaky', 'ann', 'harbor'),
    shift('poach', 'bob', 'lake'),
  ];
  edited.requests = [];
  const save = await call('PUT', '/api/state', { state: edited, baseRevision: view.json.revision }, lead);
  assert.equal(save.status, 200);

  const after = (await call('GET', '/api/state', undefined, ownerToken)).json.state;
  assert.equal(after.companyName, 'Two Hotels');
  assert.deepEqual(after.rules, { noBackToBack: true });
  const byId = Object.fromEntries(after.employees.map((e: { id: string }) => [e.id, e]));
  assert.equal(byId.ann.maxHours, 32);
  assert.deepEqual(byId.sam.locationIds, ['harbor'], 'Sam keeps their other hotel');
  assert.equal(byId.sam.homeLocationId, 'harbor');
  assert.deepEqual(byId.new.locationIds, ['lake']);
  assert.ok(byId.bob);
  assert.deepEqual(
    after.plans[week].assignments.map((a: { id: string }) => a.id).sort(),
    ['s-harbor', 's-lake-2'],
  );
  assert.deepEqual(after.requests.map((r: { id: string }) => r.id), ['r-bob']);

  // Other screens are limited too.
  const access = await call('GET', `/api/access?week=${week}`, undefined, lead);
  assert.deepEqual(
    access.json.staff.map((s: { employeeId: string }) => s.employeeId).sort(),
    ['ann', 'new'],
  );
  assert.deepEqual(access.json.cycles.map((c: { locationId: string }) => c.locationId), ['lake']);
  const managers = await call('GET', '/api/managers', undefined, lead);
  assert.equal(managers.json.managers.length, 1);
  const bobPin = await call('POST', '/api/access/employee/bob/pin', {}, lead);
  assert.equal(bobPin.status, 404);
  const settings = await call('PUT', '/api/trades/settings', { enabled: false }, lead);
  assert.equal(settings.status, 403);
  const activity = await call('GET', '/api/activity', undefined, lead);
  assert.ok(
    activity.json.items.every((item: { summary: string }) => !item.summary.includes('bob Person')),
  );
});

test('each hotel can be published on its own, and limited managers only publish theirs', async () => {
  const current = await call('GET', '/api/state', undefined, ownerToken);
  const state = current.json.state;
  // Ann works at Lakeside, Bob at Harbor (set up by the previous test).
  const plan = state.plans[week];
  plan.assignments = [
    { id: 'p-lake', date: week, employeeId: 'ann', locationId: 'lake', role: 'front-desk', templateId: 'fd-lake', start: '07:00', end: '15:00', source: 'published', tags: [] },
    { id: 'p-harbor', date: week, employeeId: 'bob', locationId: 'harbor', role: 'front-desk', templateId: 'fd-harbor', start: '07:00', end: '15:00', source: 'auto', tags: [] },
  ];
  plan.status = 'review';
  plan.locationStatus = { lake: { status: 'published', publishedAt: new Date().toISOString() }, harbor: { status: 'review' } };
  const saved = await call('PUT', '/api/state', { state, baseRevision: current.json.revision }, ownerToken);
  assert.equal(saved.status, 200);

  const cycles = (await call('GET', '/api/access/cycles', undefined, ownerToken)).json.cycles;
  const tokenFor = (id: string) => cycles.find((c: { locationId: string }) => c.locationId === id).token;
  await call('POST', '/api/access/employee/ann/pin', { pin: '1111' }, ownerToken);
  await call('POST', '/api/access/employee/bob/pin', { pin: '2222' }, ownerToken);
  const ann = await call('POST', '/api/staff/login', { token: tokenFor('lake'), employeeId: 'ann', pin: '1111' });
  const bob = await call('POST', '/api/staff/login', { token: tokenFor('harbor'), employeeId: 'bob', pin: '2222' });
  const annMe = await call('GET', '/api/staff/me', undefined, ann.json.token);
  const bobMe = await call('GET', '/api/staff/me', undefined, bob.json.token);
  assert.deepEqual(annMe.json.assignments.map((a: { id: string }) => a.id), ['p-lake']);
  assert.deepEqual(bobMe.json.assignments, [], 'Harbor is not published yet');

  // The Lakeside-only manager tries to publish Harbor too: only Lakeside is theirs.
  const lead = (await call('POST', '/api/auth/login', { email: 'lake@example.com', password: 'lake-password' })).json.token;
  const view = await call('GET', '/api/state', undefined, lead);
  const edited = structuredClone(view.json.state);
  edited.plans[week].status = 'published';
  edited.plans[week].locationStatus = { lake: { status: 'published' }, harbor: { status: 'published' } };
  const put = await call('PUT', '/api/state', { state: edited, baseRevision: view.json.revision }, lead);
  assert.equal(put.status, 200);
  const after = (await call('GET', '/api/state', undefined, ownerToken)).json.state.plans[week];
  assert.equal(after.locationStatus.harbor.status, 'review');
  assert.equal(after.locationStatus.lake.status, 'published');
  assert.equal(after.status, 'review');
});

test('shared staff cannot be double-booked across hotels by a limited manager', async () => {
  const current = await call('GET', '/api/state', undefined, ownerToken);
  const state = current.json.state;
  // Sam works at both hotels. Lakeside's manager cannot see Harbor, but Sam is
  // already working the same hours there.
  state.employees = state.employees.map((employee: { id: string }) =>
    employee.id === 'sam'
      ? { ...employee, locationIds: ['lake', 'harbor'], homeLocationId: 'lake' }
      : employee,
  );
  state.plans[week] = {
    weekStart: week,
    status: 'review',
    generatedAt: '',
    assignments: [
      {
        id: 'sam-harbor',
        date: week,
        employeeId: 'sam',
        locationId: 'harbor',
        role: 'front-desk',
        templateId: 'fd-harbor',
        start: '07:00',
        end: '15:00',
        source: 'auto',
        tags: [],
      },
    ],
  };
  const saved = await call(
    'PUT',
    '/api/state',
    { state, baseRevision: current.json.revision },
    ownerToken,
  );
  assert.equal(saved.status, 200);

  const lead = (
    await call('POST', '/api/auth/login', {
      email: 'lake@example.com',
      password: 'lake-password',
    })
  ).json.token;
  const view = await call('GET', '/api/state', undefined, lead);
  const edited = structuredClone(view.json.state);
  edited.plans[week].assignments.push(
    {
      id: 'sam-lake-clash',
      date: week,
      employeeId: 'sam',
      locationId: 'lake',
      role: 'front-desk',
      templateId: 'fd-lake',
      start: '07:00',
      end: '15:00',
      source: 'manual',
      tags: [],
    },
    {
      id: 'sam-lake-evening',
      date: week,
      employeeId: 'sam',
      locationId: 'lake',
      role: 'front-desk',
      templateId: 'fd-lake',
      start: '15:00',
      end: '23:00',
      source: 'manual',
      tags: [],
    },
  );
  const put = await call(
    'PUT',
    '/api/state',
    { state: edited, baseRevision: view.json.revision },
    lead,
  );
  assert.equal(put.status, 200);
  assert.deepEqual(
    put.json.conflicts.map((item: { employeeId: string }) => item.employeeId),
    ['sam'],
  );
  // The manager is handed the rota as saved, without the refused shift.
  assert.deepEqual(
    put.json.state.plans[week].assignments.map((item: { id: string }) => item.id).sort(),
    ['sam-lake-evening'],
  );
  // The clash is gone, the non-overlapping evening shift is kept.
  const after = (await call('GET', '/api/state', undefined, ownerToken)).json.state.plans[week];
  assert.deepEqual(
    after.assignments.map((item: { id: string }) => item.id).sort(),
    ['sam-harbor', 'sam-lake-evening'],
  );
});
