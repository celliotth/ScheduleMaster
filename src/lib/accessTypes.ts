import type { RoleId } from '../types';

export type TeamVisibility = 'names' | 'counts' | 'own';

export interface AccessSettings {
  teamVisibility: TeamVisibility;
  requireAck: boolean;
  tradesEnabled: boolean;
}

export type TradeStatus = 'open' | 'claimed' | 'cancelled' | 'expired';

export interface TradePerson {
  id: string;
  name: string;
  displayName: string;
}

export interface Trade {
  id: string;
  token?: string;
  assignmentId: string;
  weekStart: string;
  date: string;
  start: string;
  end: string;
  role: RoleId;
  label: string;
  locationId: string;
  locationName: string;
  poster: TradePerson | null;
  claimer: TradePerson | null;
  status: TradeStatus;
  note: string;
  createdAt: string;
  claimedAt: string | null;
  hoursAway: number;
  atRisk: boolean;
  requires: string[];
  requireNames?: string[];
}

export interface TradesResponse {
  trades: Trade[];
  settings: AccessSettings;
  minHours: number;
}

export interface TradeInfo {
  trade: Trade;
  staff: { id: string; displayName: string }[];
  settings: AccessSettings;
  minHours: number;
}

export interface CycleInfo {
  locationId: string;
  locationName: string;
  color: string;
  token: string;
  endsAt: string;
}

export interface CycleListResponse {
  cycles: CycleInfo[];
}

export interface StaffCycle {
  location: { id: string; name: string; color: string };
  endsAt: string;
  staff: { id: string; displayName: string }[];
}

export interface StaffShift {
  id: string;
  date: string;
  weekStart: string;
  locationId: string;
  locationName: string;
  role: RoleId;
  label: string;
  start: string;
  end: string;
}

export interface StaffTeamShift extends StaffShift {
  employeeId: string;
  displayName: string;
}

export interface StaffCount {
  date: string;
  locationId: string;
  locationName: string;
  people: number;
  roles: Partial<Record<RoleId, number>>;
}

export interface StaffLeaveRequest {
  id: string;
  employeeId: string;
  start: string;
  end: string;
  note: string;
  status: 'pending' | 'approved' | 'denied';
  createdAt: string;
}

export interface StaffExtraBlock {
  id: string;
  date: string;
  start: string;
  end: string;
  note?: string;
}

export interface StaffWeek {
  weekStart: string;
  published: boolean;
}

export interface StaffPayload {
  employee: {
    id: string;
    firstName: string;
    displayName: string;
    roles: RoleId[];
    locationIds: string[];
    language?: 'en' | 'es';
  };
  locations: { id: string; name: string; color: string }[];
  currentWeek: string;
  weeks: StaffWeek[];
  assignments: StaffShift[];
  team: StaffTeamShift[];
  teamCounts: StaffCount[];
  settings: AccessSettings;
  leaveRequests: StaffLeaveRequest[];
  extra: StaffExtraBlock[];
  acknowledgements: { week_start: string; at: string }[];
}

export type AccessStatus = 'viewed' | 'not-viewed' | 'on-leave' | 'inactive' | 'not-scheduled';

export interface AccessStaffRow {
  employeeId: string;
  name: string;
  displayName: string;
  active: boolean;
  pinSet: boolean;
  accessUntil: string | null;
  locations: { id: string; name: string; color: string }[];
  scheduledDays: number;
  onLeave: boolean;
  viewed: boolean;
  acknowledged: boolean;
  lastSeen: string | null;
  sessions: number;
  status: AccessStatus;
}

export interface NotificationItem {
  id: string;
  kind: string;
  title: string;
  body: string;
  tradeId: string | null;
  createdAt: string;
  read: boolean;
}

export interface AccessPayload {
  ready: boolean;
  weekStart: string;
  weekEnd?: string;
  published?: boolean;
  cycles: CycleInfo[];
  staff: AccessStaffRow[];
  settings: AccessSettings;
}

export interface GeneratedPin {
  employeeId: string;
  name: string;
  displayName: string;
  pin: string;
  accessUntil?: string | null;
}
