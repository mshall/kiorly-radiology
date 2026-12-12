/**
 * Canonical identity adoption (Universal Identity Framework). Describes Radiology records in the shared contract shape.
 * Read only: Radiology ids stay authoritative and nothing is linked or written.
 * Report: node src/identity-adoption.ts [--org <id>] prints mapping keys and counts only (no names, no registration numbers).
 */
import { assumedAuthority, dryRunMapping, licences, type LocalIdentityRecord } from "@kiorly/contracts";
import { Db } from "./db.ts";
import { registryResolver } from "./identity-resolver.ts";
import { withKiorlyEnv } from "./env-alias.ts";

const rec = (r: Omit<LocalIdentityRecord, "contractVersion" | "product">): LocalIdentityRecord => ({ contractVersion: "1", product: "RADIOLOGY", ...r });
const PROFESSIONAL = ["PROFESSIONAL_LICENCE", "SYNDICATE_REGISTRATION"];
const CLINICAL_ROLE = /radiolog|technician/i;

/** `issuer` is the Passport issuer; without it account subjects are left out. Each organisation is read under its own row level security. */
export async function radiologyIdentityRecords(db: Db, issuer?: string, orgId?: string): Promise<LocalIdentityRecord[]> {
  const orgs = (await db.system((c) => c.query("select id, name, country from organizations where $1::text is null or id=$1 order by id", [orgId ?? null]))).rows;
  const out: LocalIdentityRecord[] = [];
  for (const o of orgs) await db.tenant(o.id, async (c) => {
    const market: string = o.country;
    out.push(rec({ kind: "ORGANIZATION", localOrgId: o.id, localId: o.id, market, nameEn: o.name, licences: [] }));
    for (const b of (await c.query("select id, name, licence_no, licence_valid_until::text as valid_to from branches where org_id=$1 order by id", [o.id])).rows) {
      out.push(rec({ kind: "BRANCH", localOrgId: o.id, localId: b.id, market, nameEn: b.name, parentLocalId: o.id, licences: licences(assumedAuthority.facility(market), b.licence_no, b.valid_to) }));
    }
    const links = (await c.query("select id, role, display_name, passport_sub from staff_links where org_id=$1 and status<>'REVOKED' order by id", [o.id])).rows;
    // dates as text: a `date` column read as a JS Date shifts by the machine's time zone
    const creds = (await c.query("select staff_ref, issuer, number, expires_on::text as expires_on from staff_credentials where org_id=$1 and kind=any($2) and status<>'REVOKED' order by created_at, id", [o.id, PROFESSIONAL])).rows;
    // a credential's staff reference may be the staff link id or the Passport subject
    const refOf = (ref: string) => links.find((l) => l.id === ref || l.passport_sub === ref)?.id ?? ref;
    const staff = new Set<string>([...links.filter((l) => CLINICAL_ROLE.test(l.role)).map((l) => l.id), ...creds.map((x) => refOf(x.staff_ref))]);
    for (const id of [...staff].sort()) {
      const l = links.find((x) => x.id === id);
      out.push(rec({
        kind: "PRACTITIONER", localOrgId: o.id, localId: id, market, nameEn: l?.display_name ?? undefined, classification: l?.role,
        licences: creds.filter((x) => refOf(x.staff_ref) === id).flatMap((x) => licences(x.issuer, x.number, x.expires_on)),
        ...(issuer && l?.passport_sub ? { account: { issuer, subject: l.passport_sub } } : {}),
      }));
    }
  });
  return out;
}

if (process.argv[1] === import.meta.filename) {
  const i = process.argv.indexOf("--org");
  const db = new Db(process.env.RM_DATABASE_URL ?? process.env.DATABASE_URL!);
  try { console.log(JSON.stringify(await dryRunMapping(await radiologyIdentityRecords(db, withKiorlyEnv(process.env).KIORLY_OIDC_ISSUER, i > 0 ? process.argv[i + 1] : undefined), registryResolver()))); }
  finally { await db.close(); }
}
