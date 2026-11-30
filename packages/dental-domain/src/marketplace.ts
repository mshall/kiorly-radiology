/**
 * Kiorex dental service category WITHOUT duplicate dentist listings. A dentist already listed on Kiorex (a Clinic doctor whose
 * specialty is DENTISTRY) keeps ONE practitioner listing; dental services are attached to it as service types. A new
 * practitioner listing is proposed only for a verified dentist with no listing at all. Kiorex executes the plan; this decides it.
 */
export interface ExistingListing { listingId: string; practitionerKey: string; clinicId: string; specialty: string; serviceTypes: string[] }
export interface DentalProvider { practitionerKey: string; clinicId: string; verified: boolean; services: string[] }
export type ListingOp =
  | { op: "ATTACH_SERVICES"; listingId: string; serviceTypes: string[] }
  | { op: "CREATE_LISTING"; practitionerKey: string; clinicId: string; category: "dental"; serviceTypes: string[] }
  | { op: "SKIP"; practitionerKey: string; reason: "NOT_VERIFIED" | "NOTHING_NEW" | "NO_SERVICES" };

export function planDentalListings(existing: readonly ExistingListing[], providers: readonly DentalProvider[]): ListingOp[] {
  const ops: ListingOp[] = []; const seen = new Set<string>();
  for (const p of providers) {
    const key = `${p.practitionerKey}@${p.clinicId}`; if (seen.has(key)) continue; seen.add(key);
    if (!p.verified) { ops.push({ op: "SKIP", practitionerKey: p.practitionerKey, reason: "NOT_VERIFIED" }); continue; }
    const services = [...new Set(p.services)].sort();
    if (!services.length) { ops.push({ op: "SKIP", practitionerKey: p.practitionerKey, reason: "NO_SERVICES" }); continue; }
    // Same practitioner at the same clinic: never a second listing, whatever its current specialty label.
    const listing = existing.find((l) => l.practitionerKey === p.practitionerKey && l.clinicId === p.clinicId);
    if (listing) {
      const add = services.filter((s) => !listing.serviceTypes.includes(s));
      ops.push(add.length ? { op: "ATTACH_SERVICES", listingId: listing.listingId, serviceTypes: add } : { op: "SKIP", practitionerKey: p.practitionerKey, reason: "NOTHING_NEW" });
    } else ops.push({ op: "CREATE_LISTING", practitionerKey: p.practitionerKey, clinicId: p.clinicId, category: "dental", serviceTypes: services });
  }
  return ops;
}

/** Marketplace service types published by Kiorly Dental (a subset of serviceCatalogTypes in the manifest). */
export const DENTAL_MARKETPLACE_SERVICES = ["dental_consultation", "dental_cleaning", "dental_emergency", "orthodontic_consultation", "implant_consultation", "pediatric_dental_visit"] as const;
