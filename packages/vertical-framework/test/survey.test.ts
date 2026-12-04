// KVF shared S08 survey: signed link tokens (real HMAC) and the public router with in-memory product ports.
import test from "node:test";
import assert from "node:assert/strict";
import { checkSurveyAnswers, handleSurveyRequest, issueSurveyToken, readSurveyToken, surveyTokenOrg, surveyView } from "../src/index.ts";
import type { SurveyDefinition, SurveyPorts } from "../src/index.ts";

const SECRET = "s".repeat(32), OTHER = "o".repeat(40), NOW = "2027-02-10T08:00:00.000Z", LATER = "2027-02-20T08:00:00.000Z";
const SURVEY: SurveyDefinition = { surveyId: "post-visit", version: 2, orgRef: "org-a", lowScore: { nps: 6 }, questions: [
  { id: "nps", kind: "NPS", required: true, label: { en: "How likely are you to recommend us?", ar: "ما مدى احتمال أن توصي بنا؟" } },
  { id: "clean", kind: "YES_NO", required: false, label: { en: "Was the clinic clean?", ar: "هل كانت العيادة نظيفة؟" } },
  { id: "comment", kind: "TEXT", required: false, label: { en: "Anything to improve?", ar: "هل من شيء نحسّنه؟" } }] };
const claim = { orgRef: "org-a", visitRef: "visit-1", surveyId: "post-visit", surveyVersion: 2, expiresAt: "2027-02-17T08:00:00.000Z" };
function ports() {
  const answers = new Map<string, Record<string, unknown>>();
  const p: SurveyPorts = {
    async secret(o) { return o === "org-a" ? SECRET : o === "org-b" ? OTHER : null; },
    async practiceName() { return { name: "Synthetic Dental", nameAr: "عيادة تجريبية" }; },
    async survey(o, id, v) { return o === "org-a" && id === "post-visit" && v === 2 ? SURVEY : null; },
    async answered(o, v) { return answers.has(`${o}:${v}`); },
    async submit(o, v, _s, a) { answers.set(`${o}:${v}`, a); },
  };
  return { p, answers };
}
const call = (p: SurveyPorts, method: string, token: string, body?: unknown, now = NOW) => handleSurveyRequest({ method, path: `/${token}`, rawBody: body === undefined ? "" : JSON.stringify(body), now }, p);

test("token: v1 prefix, round trip, no patient key inside; tampered, expired, other-organisation and short-secret refused", () => {
  const t = issueSurveyToken(SECRET, claim); assert.match(t, /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(readSurveyToken(SECRET, t, { orgRef: "org-a", now: NOW }), claim);
  assert.equal(surveyTokenOrg(t), "org-a");
  const claims = JSON.parse(Buffer.from(t.split(".")[1]!, "base64url").toString()); assert.deepEqual(Object.keys(claims).sort(), ["e", "n", "o", "s", "v"]);
  const [v, body, sig] = t.split("."); const flipped = `${v}.${body}.${sig!.slice(0, -2)}${sig!.endsWith("AA") ? "BB" : "AA"}`;
  assert.throws(() => readSurveyToken(SECRET, flipped, { orgRef: "org-a", now: NOW }), /SURVEY_LINK_INVALID|not valid/);
  const forged = `v1.${Buffer.from(JSON.stringify({ ...claims, v: "visit-2" })).toString("base64url")}.${sig}`;
  assert.throws(() => readSurveyToken(SECRET, forged, { orgRef: "org-a", now: NOW }), (e: any) => e.code === "SURVEY_LINK_INVALID");
  assert.throws(() => readSurveyToken(SECRET, t, { orgRef: "org-a", now: LATER }), (e: any) => e.code === "SURVEY_LINK_EXPIRED");
  assert.throws(() => readSurveyToken(SECRET, t, { orgRef: "org-b", now: NOW }), (e: any) => e.code === "SURVEY_LINK_INVALID");
  assert.throws(() => readSurveyToken(OTHER, t, { orgRef: "org-a", now: NOW }), (e: any) => e.code === "SURVEY_LINK_INVALID");
  assert.throws(() => issueSurveyToken("short-secret", claim), (e: any) => e.code === "NOT_CONFIGURED");
  assert.throws(() => readSurveyToken(SECRET, `v2.${body}.${sig}`, { orgRef: "org-a", now: NOW }), (e: any) => e.code === "SURVEY_LINK_INVALID");
});

test("view: questions with both labels only; no survey id, version, organisation or visit reference", async () => {
  const v = surveyView(SURVEY); const s = JSON.stringify(v);
  for (const internal of ["post-visit", "org-a", "visit-1", "lowScore", "surveyId", "version"]) assert.ok(!s.includes(internal), internal);
  const { p } = ports(); const r = await call(p, "GET", issueSurveyToken(SECRET, claim)); assert.equal(r.status, 200);
  const b = r.body as any; assert.deepEqual(Object.keys(b).sort(), ["answered", "practice", "questions"]); assert.equal(b.answered, false); assert.equal(b.practice.nameAr, "عيادة تجريبية");
  for (const internal of ["post-visit", "org-a", "visit-1"]) assert.ok(!JSON.stringify(b).includes(internal), internal);
});

test("router: answers stored once; a second answer is 409; bad links 404, expired 410, invalid answers 400; same error shape as the vertical API", async () => {
  const { p, answers } = ports(); const t = issueSurveyToken(SECRET, claim);
  assert.equal((await call(p, "POST", t, { answers: { nps: 11 } })).status, 400);
  assert.equal(((await call(p, "POST", t, { answers: { clean: true } })).body as any).code, "ANSWER_REQUIRED");
  assert.equal(((await call(p, "POST", t, { answers: { nps: 9, surprise: 1 } })).body as any).code, "INVALID_INPUT");
  const ok = await call(p, "POST", t, { answers: { nps: 9, clean: true, comment: "  " } }); assert.equal(ok.status, 201);
  assert.deepEqual(answers.get("org-a:visit-1"), { nps: 9, clean: true }, "blank text is dropped");
  const again = await call(p, "POST", t, { answers: { nps: 3 } }); assert.equal(again.status, 409); assert.deepEqual(Object.keys(again.body as object).sort(), ["code", "message"]); assert.equal((again.body as any).code, "ALREADY_ANSWERED");
  assert.equal(((await call(p, "GET", t)).body as any).answered, true);
  assert.equal((await call(p, "GET", "v1.abc.def")).status, 404);
  assert.equal((await call(p, "GET", t, undefined, LATER)).status, 410);
  const otherOrg = issueSurveyToken(OTHER, { ...claim, orgRef: "org-b" }); assert.equal((await call(p, "GET", otherOrg)).status, 404, "a survey that is not the organisation's is not available");
  const unknownOrg = issueSurveyToken(SECRET, { ...claim, orgRef: "org-z" }); assert.equal((await call(p, "GET", unknownOrg)).status, 404, "an organisation without a secret has no valid links");
  assert.equal((await call(p, "DELETE", t)).status, 404);
  assert.equal((await handleSurveyRequest({ method: "POST", path: `/${t}`, rawBody: "[1]", now: NOW }, ports().p)).status, 400);
  const boom = { ...ports().p, async submit() { throw new Error("db down"); } };
  const r500 = await call(boom, "POST", issueSurveyToken(SECRET, { ...claim, visitRef: "visit-9" }), { answers: { nps: 5 } }); assert.equal(r500.status, 500); assert.equal((r500.body as any).code, "INTERNAL");
});

test("answer shapes: NPS 0..10, rating 1..5, yes/no boolean, text up to 2000 characters", () => {
  const s: SurveyDefinition = { ...SURVEY, questions: [{ id: "r", kind: "RATING_5", required: true, label: { en: "r", ar: "r" } }, { id: "t", kind: "TEXT", required: false, label: { en: "t", ar: "t" } }] };
  assert.deepEqual(checkSurveyAnswers(s, { r: 5 }), { r: 5 });
  assert.throws(() => checkSurveyAnswers(s, { r: 0 })); assert.throws(() => checkSurveyAnswers(s, { r: 3, t: "x".repeat(2001) })); assert.throws(() => checkSurveyAnswers(s, null));
});
