// contracts 1.57.0 /vertical/v1 served by Radiology through the KVF router, over HTTP with the real marketplace HMAC: providers, services, slots, a hold
// confirmed into a booking, forms due and a form submitted from the app; unknown clients, replays and unreachable centres refused; unserved routes say so.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { signKiorlyRequest, verifySurveyToken } from "@kiorex/contracts";
import { buildRequest } from "../src/comms.ts";
import { buildSite, createWorld, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";
import { buildServer } from "../src/http.ts";

const KEY = "kx_rad_vertical", SECRET = "vertical-secret-0123456789abcdef", WEBHOOK = "webhook-secret-0123456789abcdef";
let w: World; let S: Site; let T: Site; let base = ""; let srv: ReturnType<typeof buildServer>;
before(async () => {
  w = await createWorld(() => ({ verticalClients: [{ clientKey: KEY, secret: SECRET }], surveySigner: { clientKey: "kx_rad_webhook", secret: WEBHOOK } }) as never);
  S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: true, label: "vx" }); T = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "vy" });
  await w.app.setConfig(who.kiorly(S.orgId), "walk_in_modalities", ["US"], "ultrasound self-booking");
  srv = buildServer(w.app, w.tokens); await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r())); base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
});
after(async () => { srv?.close(); await w?.close(); });
async function call(method: string, path: string, o: { body?: unknown; org?: string; key?: string; secret?: string; reuse?: Record<string, string> } = {}) {
  const raw = o.body === undefined ? undefined : JSON.stringify(o.body);
  const sig = o.reuse ?? signKiorlyRequest({ clientKey: o.key ?? KEY, clientSecret: o.secret ?? SECRET, method, path: `/vertical/v1${path.split("?")[0]}`, ...(raw ? { body: raw } : {}) }).headers;
  const r = await fetch(`${base}/vertical/v1${path}`, { method, headers: { "content-type": "application/json", ...sig, ...(o.org ? { "X-Kiorly-Org-Ref": o.org } : {}) }, ...(raw ? { body: raw } : {}) });
  return { status: r.status, body: await r.json() as any, headers: sig };
}

test("providers, services and slots for a connected centre; unknown client, replayed nonce and an unconnected centre are refused", async () => {
  const pr = await call("GET", "/providers?product=RADIOLOGY"); assert.equal(pr.status, 200); assert.ok(pr.body.items.some((p: any) => p.orgRef === S.orgId)); assert.ok(!pr.body.items.some((p: any) => p.orgRef === T.orgId));
  assert.equal((await call("GET", "/providers", { key: "stranger", secret: "nope" })).status, 401);
  const once = await call("GET", "/providers"); assert.equal((await call("GET", "/providers", { reuse: once.headers })).status, 401, "a replayed nonce is refused");
  const sv = await call("GET", "/services", { org: S.orgId }); assert.equal(sv.status, 200);
  const us = sv.body.items.find((x: any) => x.serviceRef === S.usService); assert.equal(us.selfBookable, true); assert.equal(sv.body.items.find((x: any) => x.serviceRef === S.ctService).selfBookable, false, "CT needs a referral");
  assert.equal((await call("GET", "/services", { org: T.orgId })).status, 403);
  const sl = await call("GET", `/slots?serviceRef=${S.usService}&from=2027-01-12T06:00:00Z&to=2027-01-12T09:00:00Z`, { org: S.orgId }); assert.equal(sl.status, 200); assert.ok(sl.body.items.length > 0);
});

test("a hold from the app confirmed into a booking; forms due listed and filled from the app; plans are not Radiology's", async () => {
  const at = "2027-01-12T07:00:00.000Z";
  const h = await call("POST", "/holds", { org: S.orgId, body: { holdRef: "kx-hold-1", product: "RADIOLOGY", orgRef: S.orgId, serviceRef: S.usService, startsAt: at, endsAt: "2027-01-12T07:30:00.000Z", channel: "KIOREX_APP", patientRef: S.patientKey } });
  assert.equal(h.status, 201, JSON.stringify(h.body)); assert.equal(h.body.status, "HELD");
  const c = await call("POST", `/holds/${h.body.holdId}/confirm`, { org: S.orgId, body: {} }); assert.equal(c.status, 200, JSON.stringify(c.body)); assert.equal(c.body.status, "CONFIRMED"); assert.ok(c.body.bookingRef);
  await w.app.saveFormDraft(who.admin(S.orgId), { templateRef: "us-prep", kind: "QUESTIONNAIRE", title: { en: "Before your ultrasound", ar: "قبل الأشعة التلفزيونية" }, fields: [{ id: "fasted", kind: "YES_NO", label: { en: "Have you fasted?", ar: "هل أنت صائم؟" }, required: true }] });
  await w.app.publishForm(who.admin(S.orgId), "us-prep", {});
  const due = await call("GET", `/patients/${S.patientKey}/forms-due`, { org: S.orgId }); assert.equal(due.status, 200); const f = due.body.items.find((x: any) => x.templateRef === "us-prep");
  assert.equal(f.reason, "BEFORE_VISIT"); assert.ok(f.dueBy, "due before the booked visit");
  const sub = await call("POST", "/forms/templates/us-prep/submissions", { org: S.orgId, body: { patientRef: S.patientKey, answers: { fasted: true } } }); assert.equal(sub.status, 201, JSON.stringify(sub.body)); assert.match(sub.body.answersSha256, /^[a-f0-9]{64}$/);
  assert.ok(!(await call("GET", `/patients/${S.patientKey}/forms-due`, { org: S.orgId })).body.items.some((x: any) => x.templateRef === "us-prep"), "filled: no longer due");
  const pl = await call("GET", `/patients/${S.patientKey}/plans`, { org: S.orgId }); assert.equal(pl.status, 404); assert.equal(pl.body.code, "ROUTE_NOT_SERVED");
});

test("1.63.0 shared survey: a completed visit's invitation carries a signed sv1 link; Kiorex's answer is recorded once; a low score opens a complaint", async () => {
  const bk = (await w.db.system((c) => c.query("select id from bookings where org_id=$1 order by created_at desc limit 1", [S.orgId]))).rows[0].id as string;
  await w.db.system((c) => c.query("update bookings set state='COMPLETED', ends_at=$2 where id=$1", [bk, new Date(Date.parse(w.now()) - 3 * 3_600_000).toISOString()]));
  await w.app.setMessagingConsent(who.reception(S.orgId), S.patientKey, { consent: true });
  assert.equal((await w.app.feedbackTick()).queued, 1);
  const data = (await w.db.system((c) => c.query("select data from notifications_log where idempotency_key=$1", [`review:${bk}`]))).rows[0].data;
  const v = verifySurveyToken(data.surveyToken, [WEBHOOK], new Date(w.now())); assert.ok(v.ok); if (!v.ok) return;
  assert.equal(v.claims.product, "RADIOLOGY"); assert.equal((v.claims as { providerRef?: string }).providerRef, S.branchId, "1.67.0: the review goes to this facility's profile"); assert.equal(v.claims.clientKey, "kx_rad_webhook"); assert.match(v.claims.surveyRef, /^sv_/); assert.ok(!JSON.stringify(v.claims).includes(S.patientKey), "no patient key in the token");
  await w.db.system((c) => c.query("update patients set kiorex_passport_ref='kx-synthetic-2' where patient_key=$1", [S.patientKey]));
  const built = await w.db.tenant(S.orgId, (c) => buildRequest(c, S.orgId, { idempotencyKey: "k-review", recipientUserId: `pt-${S.patientKey}`, template: "radiology_review_invitation", channel: "PUSH", data, orgId: S.orgId }, true));
  assert.ok(built.req, built.reason); assert.equal(built.req!.variables?.link, data.surveyToken); assert.equal(built.req!.deepLink?.kind, "APPOINTMENT");
  const path = `/surveys/${v.claims.surveyRef}/responses`; const body = { responseId: "kx-resp-0001", nps: 4, comment: "long wait (synthetic)", answeredAt: w.now() };
  const r1 = await call("POST", path, { org: S.orgId, body }); assert.equal(r1.status, 200, JSON.stringify(r1.body)); assert.equal(r1.body.replayed, false);
  assert.equal((await call("POST", path, { org: S.orgId, body })).body.replayed, true);
  const r3 = await call("POST", path, { org: S.orgId, body: { ...body, responseId: "kx-resp-0002" } }); assert.equal(r3.status, 409); assert.equal(r3.body.code, "ALREADY_ANSWERED");
  assert.equal((await call("POST", "/surveys/sv_unknown/responses", { org: S.orgId, body: { ...body, responseId: "kx-resp-0003" } })).status, 404);
  const sum = await w.app.feedbackSummary(who.admin(S.orgId)); assert.equal(sum.complaints.length, 1, "a low score from the shared page opens a complaint");
});

test("1.67.0 public rating from Kiorex: latest per facility, duplicate and older events acknowledged and ignored, a low score becomes a quality task", async () => {
  const body = (o: Record<string, unknown> = {}) => ({ eventId: "kx-rating-0001", ratingId: `RADIOLOGY:${S.branchId}`, providerType: "RADIOLOGY", providerRef: S.branchId, average: 3.9, count: 10, distribution: { 1: 1, 2: 1, 3: 1, 4: 3, 5: 4 }, dimensions: { waiting: 3.1, staff: 4.6 }, lowScoreReviewRef: "kx-rev-77", updatedAt: "2027-01-13T12:00:00.000Z", ...o });
  const r1 = await call("POST", "/ratings", { org: S.orgId, body: body() }); assert.equal(r1.status, 200, JSON.stringify(r1.body)); assert.deepEqual(r1.body, { recorded: true });
  assert.deepEqual((await call("POST", "/ratings", { org: S.orgId, body: body() })).body, { recorded: false, ignored: "DUPLICATE" });
  assert.deepEqual((await call("POST", "/ratings", { org: S.orgId, body: body({ eventId: "kx-rating-0002", average: 1, updatedAt: "2027-01-01T00:00:00.000Z" }) })).body, { recorded: false, ignored: "STALE" });
  assert.equal((await call("POST", "/ratings", { org: S.orgId, body: body({ eventId: "kx-rating-0003", providerRef: "someone-elses-branch" }) })).status, 404);
  assert.equal((await call("POST", "/ratings", { org: S.orgId, body: body({ eventId: "kx-rating-0004", comment: "no text" }) })).status, 400);
  const sum = await w.app.feedbackSummary(who.admin(S.orgId));
  assert.equal(sum.publicRatings[0]!.average, 3.9); assert.equal(sum.publicRatings[0]!.dimensions.waiting, 3.1); assert.deepEqual(sum.lowScoreReviews.map((x: any) => x.reviewRef), ["kx-rev-77"]);
});

test("contracts 1.68.0: a centre with a long Arabic name still gets a survey link (before, the token was too long and no link was sent)", async () => {
  await w.db.system((c) => c.query("update organizations set name=$2 where id=$1", [S.orgId, "مركز الأشعة التشخيصية المتقدمة بالقاهرة الجديدة للتصوير الطبي"]));
  const b: any = await w.app.createBooking(who.reception(S.orgId), { serviceId: S.usService, patientKey: S.patientKey, equipmentId: S.us, start: "2027-01-20T07:00:00.000Z", end: "2027-01-20T07:30:00.000Z" });
  await w.db.system((c) => c.query("update bookings set state='COMPLETED', ends_at=$2 where id=$1", [b.bookingId, new Date(Date.parse(w.now()) - 3 * 3_600_000).toISOString()]));
  await w.app.feedbackTick();
  const data = (await w.db.system((c) => c.query("select data from notifications_log where idempotency_key=$1", [`review:${b.bookingId}`]))).rows[0]?.data;
  const v = verifySurveyToken(data?.surveyToken, [WEBHOOK], new Date(w.now())); assert.ok(v.ok, "a valid sv1 link despite the long Arabic name");
});

test("contracts 1.69.0 wording: a consent with its full wording goes to the app with the body, and the patient's signature covers that wording", async () => {
  const LONG = "I understand the benefits and risks of the contrast medium (synthetic). ".repeat(10), AR = "أوافق على الصبغة. ".repeat(40);
  await w.app.saveFormDraft(who.admin(S.orgId), { templateRef: "contrast-consent", kind: "CONSENT", title: { en: "Contrast consent", ar: "موافقة الصبغة" }, requiresSignature: true, body: { en: LONG, ar: AR },
    fields: [{ id: "agree", kind: "YES_NO", label: { en: "I agree", ar: "أوافق" }, required: true }, { id: "sig", kind: "SIGNATURE", label: { en: "Signature", ar: "التوقيع" }, required: true }] });
  await rejectsCode(w.app.publishForm(who.admin(S.orgId), "contrast-consent", {}), "LEGAL_REVIEW_REQUIRED");
  await w.app.publishForm(who.admin(S.orgId), "contrast-consent", { legalReviewRef: "LR-synthetic-1" });
  assert.ok((await call("GET", `/patients/${S.patientKey}/forms-due`, { org: S.orgId })).body.items.some((x: any) => x.templateRef === "contrast-consent"));
  const tpl = await call("GET", "/forms/templates/contrast-consent", { org: S.orgId }); assert.equal(tpl.status, 200); assert.equal(tpl.body.body.en, LONG); assert.equal(tpl.body.body.ar, AR);
  const sub = await call("POST", "/forms/templates/contrast-consent/submissions", { org: S.orgId, body: { patientRef: S.patientKey, answers: { agree: true, sig: "data:image/png;base64,AAAA" }, signature: { data: "data:image/png;base64,AAAA", by: "PATIENT", signerName: "Synthetic Patient" } } });
  assert.equal(sub.status, 201, JSON.stringify(sub.body));
  const row = (await w.db.system((c) => c.query("select signature from form_submissions where org_id=$1 and template_ref='contrast-consent'", [S.orgId]))).rows[0];
  const { templateDigest } = await import("@kiorly/vertical-framework"); const t = (await w.app.listForms(who.admin(S.orgId))).forms.find((f: any) => f.templateRef === "contrast-consent" && f.status === "PUBLISHED")!;
  assert.equal(row.signature.templateSha256, templateDigest(t as never), "the signature covers the full wording the app showed");
});
