export type RoleId = 'front-desk' | 'breakfast' | 'laundry' | 'maintenance';
export type Language = 'en' | 'es';

export interface RoleMeta {
  id: RoleId;
  name: string;
  short: string;
  color: string;
}

export const ROLES: RoleMeta[] = [
  { id: 'front-desk', name: 'Front Desk', short: 'FD', color: '#245f9e' },
  { id: 'breakfast', name: 'Breakfast', short: 'BK', color: '#c07a12' },
  { id: 'laundry', name: 'Housekeeping', short: 'HK', color: '#7a4fa0' },
  { id: 'maintenance', name: 'Maintenance', short: 'MT', color: '#2f7d5b' },
];

export const LOCATION_COLORS = ['#0e5a50', '#a8572f', '#3f5f8f', '#7a4fa0', '#2f7d5b', '#8a6d1f'];

export function roleName(id: RoleId): string {
  return ROLES.find((r) => r.id === id)?.name ?? id;
}

export function roleColor(id: RoleId): string {
  return ROLES.find((r) => r.id === id)?.color ?? '#555';
}

export interface Location {
  id: string;
  name: string;
  color: string;
  /** 0 = Sunday (default), 1 = Monday. The rota week uses this hotel setting. */
  weekStartsOn?: 0 | 1;
}

export interface DayAvailability {
  available: boolean;
  start: string;
  end: string;
}

export type ExtraRepeat = 'once' | 'weekly';

export interface ExtraBlock {
  id: string;
  /** First date of the block — the only date when it does not repeat. */
  date: string;
  start: string;
  end: string;
  note?: string;
  /** Missing means one time only, including blocks saved before this existed. */
  repeat?: ExtraRepeat;
  /** Index 0 = Sunday … 6 = Saturday. Only used for weekly blocks. */
  weekdays?: number[];
  /** Last date the weekly block applies to, inclusive. */
  until?: string;
}

export type ShiftPreference = 'any' | 'morning' | 'day' | 'evening' | 'night';
export type ShiftSlotName = Exclude<ShiftPreference, 'any'>;

/** 1 = avoid this shift, 3 = fine, 5 = their strongest shift. */
export type ShiftRating = 1 | 2 | 3 | 4 | 5;

/**
 * A skill rating per part of the day. Auto-fill leans towards strong shifts and
 * steers away from weak ones, without ever making a shift impossible to fill.
 */
export type ShiftRatings = Partial<Record<ShiftSlotName, ShiftRating>>;

export interface Certification {
  id: string;
  name: string;
  short: string;
}

/** Areas and tasks that need a current certificate before someone can cover them. */
export const CERTIFICATIONS: Certification[] = [
  { id: 'food-handlers', name: 'Food handlers permit', short: 'Food' },
  { id: 'alcohol', name: 'Alcohol / bar service', short: 'Bar' },
  { id: 'first-aid', name: 'First aid', short: 'First aid' },
  { id: 'pool', name: 'Pool / lifeguard', short: 'Pool' },
];

export function certificationName(
  id: string,
  certifications: Certification[] = CERTIFICATIONS,
): string {
  return (
    certifications.find((cert) => cert.id === id)?.name ??
    id.replace(/[-_]+/g, ' ').replace(/^./, (character) => character.toUpperCase())
  );
}

/** Certifications stay editable per schedule; older saves fall back to the defaults. */
export function certificationsFor(state: AppState): Certification[] {
  return Array.isArray(state.certifications) ? state.certifications : CERTIFICATIONS;
}

export type EmploymentType = 'full-time' | 'part-time';

export interface Employee {
  id: string;
  name: string;
  /** Managers are listed for cover but only assigned as a last resort. */
  kind?: 'staff' | 'manager';
  /** Manager coverage level: front of house, back of house, or all areas. */
  managerLevel?: 'front-of-house' | 'back-of-house' | 'all';
  /** Full-time staff are scheduled before part-time staff. */
  employmentType?: EmploymentType;
  /** Alias kept in sync for older saves/tests: true means full-time. */
  fullTime?: boolean;
  /** Alias kept in sync for older saves/tests: true means part-time. */
  partTime?: boolean;
  /** Alias kept in sync for older saves/tests. */
  employment?: 'full-time' | 'part-time' | 'full' | 'part';
  roles: RoleId[];
  /** The hotel this person is based at. */
  homeLocationId?: string;
  /** Every hotel this person can be scheduled at, including home. */
  locationIds: string[];
  /** Hours the person wants / is contracted for each week. */
  targetHours: number;
  /** Hard ceiling before overtime needs a manager decision. */
  maxHours: number;
  /** Average minutes to travel to work; shorter drives are preferred for short shifts. */
  driveMinutes?: number;
  /** Shift period this person works best; Auto-fill leans towards it. */
  shiftPreference?: ShiftPreference;
  /** The specific standard shift this person prefers, when chosen from the list. */
  preferredTemplateId?: string;
  /** How strong this person is in each part of the day. Missing means "fine". */
  shiftRatings?: ShiftRatings;
  /** Certificate ids from CERTIFICATIONS. A shift that requires one is only offered to holders. */
  certifications?: string[];
  /** The language this person sees the staff rota in. Managers can set it; staff can change it. */
  language?: Language;
  /** Index 0 = Sunday … 6 = Saturday. */
  availability: DayAvailability[];
  extra: ExtraBlock[];
  /** ISO date after which this person is no longer scheduled. */
  terminationDate?: string;
}

export interface ShiftTemplate {
  id: string;
  /** Standard shifts are shared: every hotel that uses this shift is listed here. */
  locationIds: string[];
  /** Legacy single-hotel field from older saves; use templateLocationIds(). */
  locationId?: string;
  label: string;
  role: RoleId;
  /** Index 0 = Sunday … 6 = Saturday. */
  weekdays: number[];
  start: string;
  end: string;
  headcount: number;
  /** Certificate ids someone must hold to be scheduled here. */
  requires?: string[];
}

export function templateLocationIds(template: ShiftTemplate): string[] {
  if (Array.isArray(template.locationIds)) return template.locationIds;
  return template.locationId ? [template.locationId] : [];
}

export function isFullTime(employee: Employee): boolean {
  if (employee.employmentType) return employee.employmentType !== 'part-time';
  if (employee.employment) {
    return employee.employment !== 'part-time' && employee.employment !== 'part';
  }
  if (typeof employee.partTime === 'boolean') return !employee.partTime;
  if (typeof employee.fullTime === 'boolean') return employee.fullTime;
  return true;
}

export type RequestStatus = 'pending' | 'approved' | 'denied';

export interface VacationRequest {
  id: string;
  employeeId: string;
  start: string;
  end: string;
  note: string;
  status: RequestStatus;
  createdAt: string;
}

export type AssignmentSource = 'auto' | 'manual' | 'published';
export type AssignmentTag =
  | 'overtime'
  | 'extra'
  | 'extended'
  | 'split'
  | 'manager'
  | 'trimmed'
  | 'traded'
  | 'locked'
  | 'training';

export interface Assignment {
  id: string;
  date: string;
  employeeId: string;
  locationId: string;
  role: RoleId;
  templateId: string;
  start: string;
  end: string;
  source: AssignmentSource;
  tags: AssignmentTag[];
  note?: string;
}

export type PlanStatus = 'draft' | 'review' | 'published';

export interface ShiftWindow {
  start: string;
  end: string;
}

/** Week-specific labor saver windows, keyed by date and then template id. */
export type WeekOverrides = Record<string, Record<string, ShiftWindow>>;

export interface HotelPlanStatus {
  status: PlanStatus;
  publishedAt?: string;
}

export interface Plan {
  weekStart: string;
  /** Overall status: 'published' only when every hotel's rota is published. */
  status: PlanStatus;
  /** Each hotel can be published on its own. Missing hotels follow `status`. */
  locationStatus?: Record<string, HotelPlanStatus>;
  assignments: Assignment[];
  generatedAt: string;
  publishedAt?: string;
  overrides?: WeekOverrides;
}

export type RestStrength = 'prefer' | 'block';

export interface SchedulingRules {
  /** A late finish (10pm+) is never followed by an early start (7am or earlier) the next morning. */
  noBackToBack: boolean;
  /** Two shifts may never overlap for the same person. */
  noOverlap: boolean;
  /** How many days in a row one person may be scheduled. */
  maxConsecutiveDays: { enabled: boolean; days: number };
  /** Target rest between the end of one shift and the start of the next. */
  minRest: { enabled: boolean; hours: number; strength: RestStrength };
  /** Two shifts in one day, no more than maxGapHours apart. */
  splitShift: { enabled: boolean; maxGapHours: number };
  /** Limits for a single shift. */
  shiftLength: { enabled: boolean; minHours: number; maxHours: number };
  /** Total hours one person can work in a calendar day. */
  dailyMax: { enabled: boolean; hours: number };
}

export interface AppState {
  companyName: string;
  rules: SchedulingRules;
  /** Certificates a manager can require on shifts. Missing means the built-in list. */
  certifications?: Certification[];
  locations: Location[];
  employees: Employee[];
  templates: ShiftTemplate[];
  requests: VacationRequest[];
  plans: Record<string, Plan>;
}
