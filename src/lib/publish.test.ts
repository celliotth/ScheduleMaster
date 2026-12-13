import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Assignment, Location, Plan } from '../types';
import { carryHotelStatus, hotelStatus, reopenHotels, setHotelStatus } from './publish';

const hotels: Location[] = [
  { id: 'lake', name: 'Lakeside', color: '#111' },
  { id: 'harbor', name: 'Harbor', color: '#222' },
];

const shift = (id: string, locationId: string, employeeId = 'ann'): Assignment => ({
  id,
  date: '2026-12-13',
  employeeId,
  locationId,
  role: 'front-desk',
  templateId: `fd-${locationId}`,
  start: '07:00',
  end: '15:00',
  source: 'auto',
  tags: [],
});

const draft: Plan = {
  weekStart: '2026-12-13',
  status: 'review',
  generatedAt: '',
  assignments: [shift('a', 'lake'), shift('b', 'harbor', 'bob')],
};

test('one hotel can be published on its own', () => {
  const plan = setHotelStatus(draft, ['lake'], 'published', hotels);
  assert.equal(hotelStatus(plan, 'lake'), 'published');
  assert.equal(hotelStatus(plan, 'harbor'), 'review');
  assert.equal(plan.status, 'review', 'the week is only fully published when every hotel is');
  const both = setHotelStatus(plan, ['harbor'], 'published', hotels);
  assert.equal(both.status, 'published');
});

test('an edit at one hotel only reopens that hotel', () => {
  const all = setHotelStatus(draft, ['lake', 'harbor'], 'published', hotels);
  const edited = reopenHotels(all, ['harbor'], hotels);
  assert.equal(hotelStatus(edited, 'lake'), 'published');
  assert.equal(hotelStatus(edited, 'harbor'), 'review');
  assert.equal(edited.status, 'review');
});

test('rebuilding the week keeps hotels whose shifts did not change', () => {
  const all = setHotelStatus(draft, ['lake', 'harbor'], 'published', hotels);
  const rebuilt: Plan = {
    ...draft,
    assignments: [shift('a2', 'lake'), shift('b2', 'harbor', 'cara')],
  };
  const out = carryHotelStatus(all, rebuilt, hotels);
  assert.equal(hotelStatus(out, 'lake'), 'published', 'same people and times at Lakeside');
  assert.equal(hotelStatus(out, 'harbor'), 'review', 'Harbor changed, so it needs approval again');
});

test('older saves without per-hotel status still read correctly', () => {
  const old: Plan = { ...draft, status: 'published' };
  assert.equal(hotelStatus(old, 'lake'), 'published');
  assert.equal(hotelStatus(old, 'harbor'), 'published');
});
