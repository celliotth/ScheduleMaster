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
