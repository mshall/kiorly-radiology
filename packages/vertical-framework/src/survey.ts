/**
 * S08 post-visit survey, built once here (KVF 1.6) so every vertical (Radiology, Dental, ...) serves the same signed link, the same public routes and the same
 * page (web/survey.html). The link carries a signed token naming the organisation, the visit, the survey and its version, never the patient: opening it
 * shows only the practice name and the questions. The product supplies the HMAC secret per organisation, its survey definition (the @kiorex/engines feedback
 * `Survey` shape) and the submit port, where it maps the visit to its patient, runs engines `feedback.validateResponse` and `isLowScore` (a low score opens
 * a complaint), and refuses a second answer for the visit (ALREADY_ANSWERED). KVF itself imports no engines code.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { DomainError } from "./errors.ts";

export type SurveyQuestionKind = "NPS" | "RATING_5" | "YES_NO" | "TEXT";
export interface SurveyQuestion { id: string; kind: SurveyQuestionKind; required: boolean; label: { ar: string; en: string } }
/** Same fields as @kiorex/engines feedback `Survey` (structurally compatible), so the product passes its engine survey as it is. */
export interface SurveyDefinition { surveyId: string; version: number; orgRef: string; questions: SurveyQuestion[]; lowScore: { nps?: number; rating?: number } }
export interface SurveyClaim { orgRef: string; visitRef: string; surveyId: string; surveyVersion: number; expiresAt: string }
export type SurveyAnswer = number | boolean | string;

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");
const sign = (secret: string, body: string) => createHmac("sha256", secret).update(`v1.${body}`).digest();
const ensureSecret = (secret: string) => { if (!secret || secret.length < 32) throw new DomainError("NOT_CONFIGURED", "the survey link needs a secret of 32 characters or more"); };

/** A survey link token: `v1.<claims>.<HMAC-SHA256>`. Claims hold the organisation, visit, survey and expiry only (no patient key, no name). */
export function issueSurveyToken(secret: string, c: SurveyClaim): string {
  ensureSecret(secret);
  if (!Number.isInteger(c.surveyVersion) || !c.orgRef || !c.visitRef || !c.surveyId || !(Date.parse(c.expiresAt) > 0)) throw new DomainError("INVALID_INPUT", "orgRef, visitRef, surveyId, surveyVersion and expiresAt are required");
  const body = b64(JSON.stringify({ o: c.orgRef, v: c.visitRef, s: c.surveyId, n: c.surveyVersion, e: Math.floor(Date.parse(c.expiresAt) / 1000) }));
  return `v1.${body}.${sign(secret, body).toString("base64url")}`;
}
/** The organisation a token claims, read before verification so the product can pick that organisation's secret. Never trusted on its own. */
export function surveyTokenOrg(token: string): string | null {
  const [v, body] = String(token).split(".");
  if (v !== "v1" || !body) return null;
  try { const p = JSON.parse(Buffer.from(body, "base64url").toString("utf8")); return typeof p.o === "string" && /^[A-Za-z0-9_.:-]{1,80}$/.test(p.o) ? p.o : null; } catch { return null; }
}
/** Verifies a token (constant-time signature check, organisation, expiry) and returns its claims. */
export function readSurveyToken(secret: string, token: string, expect: { orgRef: string; now: string }): SurveyClaim {
  ensureSecret(secret);
  const [v, body, sig, extra] = String(token).split(".");
  const want = v === "v1" && body && extra === undefined ? sign(secret, body) : null;
  const got = sig ? Buffer.from(sig, "base64url") : Buffer.alloc(0);
  if (!want || got.length !== want.length || !timingSafeEqual(got, want)) throw new DomainError("SURVEY_LINK_INVALID", "this survey link is not valid");
  let p: { o?: unknown; v?: unknown; s?: unknown; n?: unknown; e?: unknown };
  try { p = JSON.parse(Buffer.from(body!, "base64url").toString("utf8")); } catch { throw new DomainError("SURVEY_LINK_INVALID", "this survey link is not valid"); }
  if (p.o !== expect.orgRef || typeof p.v !== "string" || typeof p.s !== "string" || !Number.isInteger(p.n)) throw new DomainError("SURVEY_LINK_INVALID", "this survey link is not valid");
  if (typeof p.e !== "number" || p.e * 1000 <= Date.parse(expect.now)) throw new DomainError("SURVEY_LINK_EXPIRED", "this survey link has expired");
  return { orgRef: p.o as string, visitRef: p.v, surveyId: p.s, surveyVersion: p.n as number, expiresAt: new Date((p.e as number) * 1000).toISOString() };
}

/** What the public page shows: question ids, kinds, whether required, and both labels. No survey id, version, organisation or visit reference. */
export function surveyView(s: SurveyDefinition): { questions: SurveyQuestion[] } {
  return { questions: s.questions.map((q) => ({ id: q.id, kind: q.kind, required: !!q.required, label: { ar: q.label.ar, en: q.label.en } })) };
}
/** Shape check of submitted answers against the questions (the product still runs engines `feedback.validateResponse`). */
export function checkSurveyAnswers(s: SurveyDefinition, answers: unknown): Record<string, SurveyAnswer> {
  if (!answers || typeof answers !== "object" || Array.isArray(answers)) throw new DomainError("INVALID_INPUT", "answers must be an object");
  const out: Record<string, SurveyAnswer> = {}; const byId = new Map(s.questions.map((q) => [q.id, q]));
  for (const [k, v] of Object.entries(answers as Record<string, unknown>)) {
    const q = byId.get(k); if (!q) throw new DomainError("INVALID_INPUT", `unknown question ${k.slice(0, 40)}`);
    const ok = q.kind === "NPS" ? Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 10 : q.kind === "RATING_5" ? Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 5 : q.kind === "YES_NO" ? typeof v === "boolean" : typeof v === "string" && v.length <= 2000;
    if (!ok) throw new DomainError("INVALID_INPUT", `answer to ${q.id} is not valid`);
    if (q.kind === "TEXT" && (v as string).trim() === "") continue; out[k] = v as SurveyAnswer;
  }
  for (const q of s.questions) if (q.required && out[q.id] === undefined) throw new DomainError("ANSWER_REQUIRED", `question ${q.id} needs an answer`);
  return out;
}

export interface SurveyRequest { method: string; /** path after the mount point (e.g. /survey/v1), i.e. "/<token>" */ path: string; rawBody: string; now: string }
export interface SurveyResponse { status: number; body: unknown }
export interface SurveyPorts {
  /** The organisation's survey-link secret (32+ characters), or null when the organisation has none (every link is then invalid). */
  secret(orgRef: string): Promise<string | null>;
  /** The practice as shown to the patient. */
  practiceName(orgRef: string): Promise<{ name: string; nameAr?: string }>;
  /** The survey definition the link was issued for (same id and version), or null when it no longer exists. */
  survey(orgRef: string, surveyId: string, version: number): Promise<SurveyDefinition | null>;
  /** Whether this visit already has an answer. */
  answered(orgRef: string, visitRef: string): Promise<boolean>;
  /** Stores the answers for the visit (maps the visit to its patient, runs the engine checks, opens a complaint on a low score). Throws ALREADY_ANSWERED on a second answer. */
  submit(orgRef: string, visitRef: string, survey: SurveyDefinition, answers: Record<string, SurveyAnswer>): Promise<void>;
}
const err = (status: number, code: string, message: string): SurveyResponse => ({ status, body: { code, message } });
const STATUS: Record<string, number> = { INVALID_INPUT: 400, BAD_REQUEST: 400, ANSWER_REQUIRED: 400, FEEDBACK_INVALID: 400, SURVEY_LINK_INVALID: 404, NOT_FOUND: 404, SURVEY_LINK_EXPIRED: 410, ALREADY_ANSWERED: 409, DUPLICATE: 409, NOT_CONFIGURED: 404 };

/** Handles the two public survey routes: GET /<token> (practice and questions) and POST /<token> (answers). Never throws; same error shape as handleVerticalRequest. */
export async function handleSurveyRequest(req: SurveyRequest, ports: SurveyPorts): Promise<SurveyResponse> {
  try {
    const parts = req.path.replace(/^\/+|\/+$/g, "").split("/"); const token = parts[0] ?? ""; const m = req.method.toUpperCase();
    if (parts.length !== 1 || !/^v1\.[A-Za-z0-9_-]{1,600}\.[A-Za-z0-9_-]{20,64}$/.test(token)) return err(404, "SURVEY_LINK_INVALID", "this survey link is not valid");
    if (m !== "GET" && m !== "POST") return err(404, "NOT_FOUND", "no such route");
    const orgRef = surveyTokenOrg(token); const secret = orgRef ? await ports.secret(orgRef) : null;
    if (!orgRef || !secret) return err(404, "SURVEY_LINK_INVALID", "this survey link is not valid");
    const c = readSurveyToken(secret, token, { orgRef, now: req.now });
    const survey = await ports.survey(orgRef, c.surveyId, c.surveyVersion); if (!survey) return err(404, "SURVEY_LINK_INVALID", "this survey is no longer available");
    if (m === "GET") { const p = await ports.practiceName(orgRef); return { status: 200, body: { practice: { name: p.name, ...(p.nameAr ? { nameAr: p.nameAr } : {}) }, ...surveyView(survey), answered: await ports.answered(orgRef, c.visitRef) } }; }
    let body: Record<string, unknown>;
    try { const b = JSON.parse(req.rawBody || "{}"); if (!b || typeof b !== "object" || Array.isArray(b)) throw new Error(); body = b; } catch { return err(400, "INVALID_INPUT", "the body must be a JSON object"); }
    if (await ports.answered(orgRef, c.visitRef)) return err(409, "ALREADY_ANSWERED", "this visit already has an answer; thank you");
    await ports.submit(orgRef, c.visitRef, survey, checkSurveyAnswers(survey, body.answers));
    return { status: 201, body: { received: true } };
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (e instanceof DomainError || (code && /^[A-Z_]+$/.test(code))) return err(STATUS[code!] ?? 409, code!, (e as Error).message);
    return err(500, "INTERNAL", "unexpected error");
  }
}
