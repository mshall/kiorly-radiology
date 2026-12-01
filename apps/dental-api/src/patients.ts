import { createHash, randomBytes } from "node:crypto";
import { DomainError } from "@kiorly/vertical-framework";
import { alertsOf, ageYearsAt, validateProfile } from "@kiorly/dental-domain";
import type { PatientProfile } from "@kiorly/dental-domain";
import { bad, checkRev, ident, isoDate, notFound, obj, row, str } from "./core.ts";
import type { Ctx, Op, Rec } from "./core.ts";

const FD = ["dental.front_desk", "dental.chart", "dental.plan", "dental.admin"];
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const cleanProfile = (v: unknown): PatientProfile => {
  const o = obj(v, "profile");
  const p: PatientProfile = { fullName: String(o.fullName ?? ""), ...(o.phone !== undefined ? { phone: String(o.phone) } : {}), ...(o.sex ? { sex: o.sex } : {}), locale: o.locale === "ar" ? "ar" : "en", messagingOptIn: o.messagingOptIn === true,
    allergies: o.allergies ?? [], conditions: o.conditions ?? [], medications: o.medications ?? [], ...(typeof o.pregnant === "boolean" ? { pregnant: o.pregnant } : {}), ...(typeof o.anticoagulant === "boolean" ? { anticoagulant: o.anticoagulant } : {}), ...(o.notes ? { notes: String(o.notes) } : {}) };
  const issues = validateProfile(p); if (issues.length) throw new DomainError("PROFILE_INVALID", issues.join("; "));
  return p;
};
export const patientView = (r: Rec, now: string) => {
  const dob = (r.dob as Date).toISOString().slice(0, 10); const profile = (r.profile ?? undefined) as PatientProfile | undefined;
  return { id: r.patient_ref, patientRef: r.patient_ref, dob, age: ageYearsAt(dob, now), ...(profile ? { profile } : {}), alerts: alertsOf(profile), rev: r.profile_rv };
};

export function patientsApi(op: Op) {
  const registerPatient = op({ name: "register-patient", perm: FD, write: true, entity: "patient" }, async (x, i: Rec) => {
    const ref = ident(i.patientRef, "patientRef"); const dob = isoDate(i.dob, "dob").slice(0, 10);
    if (Date.parse(dob) > Date.parse(x.now)) throw bad("date of birth is in the future");
    await x.c.query("insert into patients(org_id,patient_ref,dob,profile) values($1,$2,$3,$4)", [x.orgId, ref, dob, i.profile ? JSON.stringify(cleanProfile(i.profile)) : null]);
    return { id: ref, patientRef: ref };
  });
  const updateProfile = op({ name: "update-patient-profile", perm: FD, write: true, entity: "patient" }, async (x, i: Rec) => {
    const ref = ident(i.patientRef, "patientRef"); const r = await row(x.c, "patients", x.orgId, ref, true);
    if (i.expectedRev !== undefined && i.expectedRev !== r.profile_rv) throw new DomainError("VERSION_CONFLICT", `expected revision ${String(i.expectedRev)}, record is at ${String(r.profile_rv)}`);
    await x.c.query("update patients set profile=$3, profile_rv=profile_rv+1 where org_id=$1 and patient_ref=$2", [x.orgId, ref, JSON.stringify(cleanProfile(i.profile))]);
    return { ...patientView(await row(x.c, "patients", x.orgId, ref), x.now) };
  });
  const getPatient = op({ name: "get-patient", perm: ["dental.view"], audit: true, entity: "patient" }, async (x, i: { patientRef: string }) => patientView(await row(x.c, "patients", x.orgId, i.patientRef), x.now));
  const searchPatients = op({ name: "search-patients", perm: ["dental.view"] }, async (x, i: { q?: string; limit?: number }) => {
    const q = (i.q ?? "").trim().slice(0, 60); const lim = Math.min(Math.max(Number(i.limit) || 30, 1), 100);
    const like = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
    const rows = (await x.c.query("select * from patients where org_id=$1 and ($2='' or patient_ref ilike $3 or profile->>'fullName' ilike $3 or profile->>'phone' ilike $3) order by coalesce(profile->>'fullName', patient_ref) limit $4", [x.orgId, q, like, lim])).rows;
    return { patients: rows.map((r) => { const v = patientView(r as Rec, x.now); return { patientRef: v.patientRef, dob: v.dob, age: v.age, fullName: v.profile?.fullName ?? null, alerts: v.alerts.filter((a) => a.kind === "ALLERGY").length }; }) };
  });

  /** One round trip for the chart header: alerts, last examinations, plans, next visits, recalls and the balance. Ids and states only; no free text. */
  const summary = op({ name: "patient-summary", perm: ["dental.view"], audit: true, entity: "patient" }, async (x, i: { patientRef: string }) => {
    const ref = i.patientRef; const p = patientView(await row(x.c, "patients", x.orgId, ref), x.now);
    const q = async (sql: string) => (await x.c.query(sql, [x.orgId, ref])).rows as Rec[];
    const [exam] = await q("select id, version, status, dentition from exams where org_id=$1 and patient_ref=$2 order by version desc limit 1");
    const [perio] = await q("select id, version, status from perio_charts where org_id=$1 and patient_ref=$2 order by version desc limit 1");
    const plans = await q("select id, clinical_state from plans where org_id=$1 and patient_ref=$2 order by created_at desc limit 10");
    const appts = await q("select id, state, starts_at, chair_id from appointments where org_id=$1 and patient_ref=$2 and state in ('BOOKED','CONFIRMED','CHECKED_IN','IN_CHAIR') order by starts_at limit 5");
    const recalls = await q("select id, kind, due_on, state from recalls where org_id=$1 and patient_ref=$2 and state in ('DUE','CONTACTED','BOOKED') order by due_on limit 5");
    const [bal] = await q("select coalesce(sum((select coalesce(sum((l->>'qty')::int*(l->>'unitMinor')::int-(l->>'discountMinor')::int),0) from jsonb_array_elements(invoice->'lines') l) - (select coalesce(sum(case when r->>'kind'='PAYMENT' then (r->>'amountMinor')::int else -(r->>'amountMinor')::int end),0) from jsonb_array_elements(invoice->'receipts') r)),0)::int as due from invoices where org_id=$1 and patient_ref=$2 and status='ISSUED'");
    const [counts] = await q("select (select count(*) from attachments where org_id=$1 and patient_ref=$2 and archived_at is null)::int attachments, (select count(*) from consents where org_id=$1 and patient_ref=$2 and not withdrawn)::int consents, (select count(*) from notes where org_id=$1 and patient_ref=$2)::int notes");
    return { patient: p, latestExam: exam ?? null, latestPerio: perio ?? null, plans: plans.map((r) => ({ id: r.id, state: r.clinical_state })), upcoming: appts.map((r) => ({ id: r.id, state: r.state, start: (r.starts_at as Date).toISOString(), chairId: r.chair_id })),
      recalls: recalls.map((r) => ({ id: r.id, kind: r.kind, dueOn: (r.due_on as Date).toISOString().slice(0, 10), state: r.state })), balanceDueMinor: bal?.due ?? 0, counts };
  });

  // ---- patient app link: staff issue a one-time code, the patient enters it in the Kiorex app, the platform redeems it with its service token
  const linkCode = op({ name: "issue-link-code", perm: FD, write: true, flag: "dental.patient_app", entity: "patient-link" }, async (x, i: Rec) => {
    const ref = ident(i.patientRef, "patientRef"); await row(x.c, "patients", x.orgId, ref);
    const code = randomBytes(5).toString("hex").toUpperCase(); const exp = new Date(Date.parse(x.now) + 15 * 60_000).toISOString();
    await x.c.query("insert into link_codes(org_id,code_hash,patient_ref,expires_at,created_by) values($1,$2,$3,$4,$5)", [x.orgId, sha(`${x.orgId}:${code}`), ref, exp, x.p.userId]);
    return { id: `link:${ref}`, code, expiresAt: exp };
  });
  const redeem = op({ name: "redeem-link-code", perm: ["dental.patient_service"], write: true, flag: "dental.patient_app", entity: "patient-link" }, async (x, i: Rec) => {
    const code = str(i.code, "code", 20).toUpperCase().replace(/[^A-F0-9]/g, ""); const user = ident(i.kiorexUserRef, "kiorexUserRef");
    const r = await x.c.query("update link_codes set used_at=$3 where org_id=$1 and code_hash=$2 and used_at is null and expires_at > $3 returning patient_ref", [x.orgId, sha(`${x.orgId}:${code}`), x.now]);
    if (!r.rowCount) throw new DomainError("LINK_CODE_INVALID", "the code is wrong, expired or already used");
    const ref = r.rows[0].patient_ref as string;
    await x.c.query("insert into patient_links(org_id,kiorex_user_ref,patient_ref) values($1,$2,$3) on conflict (org_id,kiorex_user_ref,patient_ref) do update set revoked_at=null, linked_at=$4", [x.orgId, user, ref, x.now]);
    return { id: `link:${ref}`, patientRef: ref };
  });
  const revokeLink = op({ name: "revoke-link", perm: ["dental.patient_service", ...FD], write: true, entity: "patient-link" }, async (x, i: Rec) => {
    const r = await x.c.query("update patient_links set revoked_at=$4 where org_id=$1 and kiorex_user_ref=$2 and patient_ref=$3 and revoked_at is null returning patient_ref", [x.orgId, ident(i.kiorexUserRef, "kiorexUserRef"), ident(i.patientRef, "patientRef"), x.now]);
    if (!r.rowCount) throw notFound("active link");
    return { id: `link:${i.patientRef}`, revoked: true };
  });
  void checkRev; void (null as unknown as Ctx);
  return { registerPatient, updateProfile, getPatient, searchPatients, summary, linkCode, redeem, revokeLink };
}
