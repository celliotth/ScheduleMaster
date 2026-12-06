import type { RoleId, ShiftTemplate } from '../types';

export type PresetId = 'full-service' | 'small-bnb' | 'breakfast-only' | 'custom';

interface PresetShift {
  label: string;
  role: RoleId;
  weekdays: number[];
  start: string;
  end: string;
  headcount: number;
}

export interface LocationPreset {
  id: PresetId;
  name: string;
  description: string;
  shifts: PresetShift[];
}

export const LOCATION_PRESETS: LocationPreset[] = [
  {
    id: 'full-service',
    name: 'Full-service hotel',
    description: 'Breakfast, two front-desk shifts, laundry and weekday maintenance.',
    shifts: [
      { label: 'Breakfast attendant', role: 'breakfast', weekdays: [0, 1, 2, 3, 4, 5, 6], start: '06:00', end: '11:00', headcount: 1 },
      { label: 'Front desk — morning', role: 'front-desk', weekdays: [0, 1, 2, 3, 4, 5, 6], start: '07:00', end: '15:00', headcount: 1 },
      { label: 'Front desk — evening', role: 'front-desk', weekdays: [0, 1, 2, 3, 4, 5, 6], start: '15:00', end: '23:00', headcount: 1 },
      { label: 'Laundry', role: 'laundry', weekdays: [1, 2, 3, 4, 5, 6], start: '09:00', end: '17:00', headcount: 1 },
      { label: 'Maintenance', role: 'maintenance', weekdays: [1, 2, 3, 4, 5], start: '08:00', end: '16:00', headcount: 1 },
    ],
  },
  {
    id: 'small-bnb',
    name: 'Small B&B',
    description: 'One breakfast shift, daytime and evening front desk, housekeeping.',
    shifts: [
      { label: 'Breakfast', role: 'breakfast', weekdays: [0, 1, 2, 3, 4, 5, 6], start: '07:00', end: '11:00', headcount: 1 },
      { label: 'Front desk — day', role: 'front-desk', weekdays: [0, 1, 2, 3, 4, 5, 6], start: '08:00', end: '14:00', headcount: 1 },
      { label: 'Front desk — evening', role: 'front-desk', weekdays: [0, 1, 2, 3, 4, 5, 6], start: '14:00', end: '20:00', headcount: 1 },
      { label: 'Housekeeping', role: 'laundry', weekdays: [1, 2, 3, 4, 5, 6], start: '09:00', end: '15:00', headcount: 1 },
      { label: 'Maintenance', role: 'maintenance', weekdays: [2, 4], start: '09:00', end: '12:00', headcount: 1 },
    ],
  },
  {
    id: 'breakfast-only',
    name: 'Breakfast-only inn',
    description: 'A single breakfast shift every morning.',
    shifts: [
      { label: 'Breakfast', role: 'breakfast', weekdays: [0, 1, 2, 3, 4, 5, 6], start: '07:00', end: '11:00', headcount: 1 },
    ],
  },
  {
    id: 'custom',
    name: 'Start from scratch',
    description: 'No shifts — build the coverage yourself.',
    shifts: [],
  },
];

export function buildPresetShifts(
  locationId: string,
  presetId: string,
  makeId: () => string,
): ShiftTemplate[] {
  const preset = LOCATION_PRESETS.find((p) => p.id === presetId);
  if (!preset) return [];
  return preset.shifts.map((shift) => ({ ...shift, id: makeId(), locationIds: [locationId] }));
}
