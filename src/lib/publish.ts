import type { Location, Plan, PlanStatus } from '../types';

/** One hotel's status for the week. Older saves have only the overall status. */
export function hotelStatus(plan: Plan | undefined, locationId: string): PlanStatus {
  if (!plan) return 'draft';
  return plan.locationStatus?.[locationId]?.status ?? plan.status;
}

export function isHotelPublished(plan: Plan | undefined, locationId: string): boolean {
  return hotelStatus(plan, locationId) === 'published';
}

/** Hotels published this week, out of the ones given. */
export function publishedHotels(plan: Plan | undefined, locations: Location[]): Location[] {
  return locations.filter((location) => isHotelPublished(plan, location.id));
}

/**
 * Set some hotels' status and recompute the overall one: the week counts as
 * published only when every hotel is.
 */
export function setHotelStatus(
  plan: Plan,
  locationIds: string[],
  status: PlanStatus,
  locations: Location[],
  at: string = new Date().toISOString(),
): Plan {
  const targets = new Set(locationIds);
  const locationStatus: NonNullable<Plan['locationStatus']> = {};
  for (const location of locations) {
    const current = plan.locationStatus?.[location.id];
    if (targets.has(location.id)) {
      locationStatus[location.id] =
        status === 'published' ? { status, publishedAt: at } : { status };
    } else {
      locationStatus[location.id] = current ?? {
        status: plan.status,
        ...(plan.status === 'published' && plan.publishedAt ? { publishedAt: plan.publishedAt } : {}),
      };
    }
  }
  const allPublished =
    locations.length > 0 && locations.every((location) => locationStatus[location.id].status === 'published');
  const next: Plan = {
    ...plan,
    locationStatus,
    status: allPublished ? 'published' : status === 'published' ? 'review' : status,
  };
  if (status === 'published') next.publishedAt = at;
  return next;
}

/** An edit at some hotels sends just those hotels back for approval. */
export function reopenHotels(plan: Plan, locationIds: string[], locations: Location[]): Plan {
  const affected = [...new Set(locationIds)].filter(Boolean);
  if (!affected.length) return plan;
  return setHotelStatus(plan, affected, 'review', locations);
}

function hotelSignature(plan: Plan, locationId: string): string {
  return plan.assignments
    .filter((a) => a.locationId === locationId)
    .map((a) => `${a.date}|${a.employeeId}|${a.templateId}|${a.start}|${a.end}`)
    .sort()
    .join(';');
}

/**
 * After the week is rebuilt (Auto-fill, leave approval…), hotels whose shifts
 * came out exactly the same keep their status; only changed hotels go back
 * for approval.
 */
export function carryHotelStatus(previous: Plan | undefined, next: Plan, locations: Location[]): Plan {
  if (!previous) return next;
  const unchanged = locations
    .filter((location) => isHotelPublished(previous, location.id))
    .filter((location) => hotelSignature(previous, location.id) === hotelSignature(next, location.id))
    .map((location) => location.id);
  if (!unchanged.length) return next;
  const base: Plan = { ...next, status: 'review', locationStatus: undefined };
  let out = setHotelStatus(base, [], 'review', locations);
  for (const id of unchanged) {
    out = {
      ...out,
      locationStatus: { ...out.locationStatus, [id]: previous.locationStatus?.[id] ?? { status: 'published', publishedAt: previous.publishedAt } },
    };
  }
  const allPublished = locations.every((l) => out.locationStatus?.[l.id]?.status === 'published');
  return { ...out, status: allPublished ? 'published' : 'review', publishedAt: previous.publishedAt };
}
