import http from "node:http";
import https from "node:https";
import dns from "node:dns";
import net from "node:net";
import { randomUUID } from "node:crypto";
import { DomainError, STUDY_DAY_LIMIT } from "@kiorly/radiology-domain";
import type { ArchiveStudy, PacsAdapter, InstanceInput, StudyRef } from "@kiorly/radiology-domain";
import { assertSecretRef } from "./secrets.ts";
import type { SecretStore } from "./secrets.ts";
import { isDicomUid } from "./dicom.ts";

/**
 * DICOMweb client (QIDO-RS, WADO-RS, STOW-RS; PS3.18) and the vendor-neutral PACS port implementation on top of it.
 * Works against any conformant archive (Orthanc, dcm4chee, Google/AWS/Azure DICOMweb gateways, Huawei or on-premise PACS).
 *
 * Safety rules enforced here, each covered by tests:
 *  - PHI never leaves in an error message, a log line or a URL we print: queries (accession, patient ids) are never logged,
 *    only a fixed operation label, status class and duration.
 *  - Credentials are references in configuration; values exist in memory only for the duration of a request.
 *  - TLS is verified. A tenant may pin its own CA and present a client certificate (mTLS); verification cannot be switched off.
 *  - Link-local and cloud-metadata addresses are refused at connect time (SSRF), after DNS resolution.
 *  - Every call has a hard deadline; a response over `maxBytes` is aborted.
 */

export type PacsAuthConfig = { type: "none" } | { type: "basic"; usernameRef: string; passwordRef: string } | { type: "bearer"; tokenRef: string };
export interface PacsConnectionConfig {
  /** DICOMweb root, e.g. https://pacs.clinic.example/dicom-web (no query, no credentials). */
  baseUrl: string;
  auth: PacsAuthConfig;
  tls?: { caRef?: string; clientCertRef?: string; clientKeyRef?: string; servername?: string };
  timeoutMs?: number;
  maxResponseBytes?: number;
  /** OHIF-style viewer. `{studyUid}` is required; `{token}` optional (use a URL fragment so it is never sent to a server log). */
  viewer?: { urlTemplate: string };
  /** DICOM network side (design: handled by the Edge Gateway, see RAD_PACS_DRIVE_INTEGRATION.md). Stored for the gateway; unused by the web client. */
  worklist?: { calledAet: string; callingAet: string; host: string; port: number };
}

/**
 * `managedArchives`: archives this DEPLOYMENT runs on its private network (for example the compose service `orthanc`), each bound to exactly one organisation
 * (host name -> organisation id). Plain HTTP is accepted for such a host only from its own organisation (traffic never leaves the host's container network);
 * every other organisation is refused that host whatever the scheme, so a shared archive can never be read across tenants. Set by the operator, never by a tenant.
 */
export interface PacsPolicy { allowInsecureLoopback: boolean; maxTimeoutMs: number; allowedHosts?: string[]; managedArchives?: Record<string, string> }
export const DEFAULT_POLICY: PacsPolicy = { allowInsecureLoopback: false, maxTimeoutMs: 120_000 };

const isLoopback = (h: string) => h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h === "::1" || h.endsWith(".localhost");
/** Addresses a tenant-configured PACS can never be: link-local (cloud metadata 169.254.169.254, Alibaba/Huawei 100.100.100.200), unspecified, multicast. Private LAN ranges ARE allowed (PACS lives on private networks). */
export function isForbiddenAddress(ip: string): boolean {
  const v = net.isIP(ip);
  if (v === 4) { const [a, b] = ip.split(".").map(Number) as [number, number]; return a === 169 && b === 254 || a === 0 || a >= 224 || (a === 100 && b === 100); }
  if (v === 6) { const l = ip.toLowerCase(); return l === "::" || l.startsWith("fe80:") || l.startsWith("ff") || l.startsWith("fd00:ec2") || l.startsWith("::ffff:169.254.") || l.startsWith("::ffff:100.100."); }
  return false;
}

export function validatePacsConfig(cfg: PacsConnectionConfig, policy: PacsPolicy = DEFAULT_POLICY, orgId?: string): PacsConnectionConfig {
  let u: URL;
  try { u = new URL(cfg.baseUrl); } catch { throw new DomainError("PACS_CONFIG", "baseUrl is not a valid URL"); }
  if (u.username || u.password) throw new DomainError("PACS_CONFIG", "credentials must not be placed in the URL");
  if (u.search || u.hash) throw new DomainError("PACS_CONFIG", "baseUrl must not carry a query or fragment");
  const host = u.hostname;
  const loop = isLoopback(host);
  const managedOrg = policy.managedArchives?.[host];
  if (managedOrg !== undefined && managedOrg !== orgId) throw new DomainError("PACS_CONFIG", "this archive belongs to another organisation");
  if (u.protocol !== "https:" && !(u.protocol === "http:" && ((loop && policy.allowInsecureLoopback) || managedOrg !== undefined))) throw new DomainError("PACS_CONFIG", "HTTPS is required (plain HTTP only for loopback in development or the deployment's own managed archive)");
  if (net.isIP(host.replace(/^\[|\]$/g, "")) && isForbiddenAddress(host.replace(/^\[|\]$/g, ""))) throw new DomainError("PACS_CONFIG", "this address range is not allowed");
  if (policy.allowedHosts?.length && !policy.allowedHosts.includes(host)) throw new DomainError("PACS_CONFIG", "host is not on the deployment allow-list");
  const a = cfg.auth as { type?: string };
  if (a?.type === "basic") { assertSecretRef((cfg.auth as any).usernameRef, "usernameRef"); assertSecretRef((cfg.auth as any).passwordRef, "passwordRef"); }
  else if (a?.type === "bearer") assertSecretRef((cfg.auth as any).tokenRef, "tokenRef");
  else if (a?.type === "none") { if (!loop && !cfg.tls?.clientCertRef) throw new DomainError("PACS_CONFIG", "no authentication is allowed only on loopback or with a client certificate"); }
  else throw new DomainError("PACS_CONFIG", "auth.type must be none, basic or bearer");
  for (const k of ["caRef", "clientCertRef", "clientKeyRef"] as const) if (cfg.tls?.[k] !== undefined) assertSecretRef(cfg.tls[k], `tls.${k}`);
  if (!!cfg.tls?.clientCertRef !== !!cfg.tls?.clientKeyRef) throw new DomainError("PACS_CONFIG", "a client certificate needs both clientCertRef and clientKeyRef");
  if (cfg.timeoutMs !== undefined && (!Number.isInteger(cfg.timeoutMs) || cfg.timeoutMs < 500 || cfg.timeoutMs > policy.maxTimeoutMs)) throw new DomainError("PACS_CONFIG", `timeoutMs must be 500 to ${policy.maxTimeoutMs}`);
  if (cfg.viewer) validateViewerTemplate(cfg.viewer.urlTemplate, policy);
  if (cfg.worklist) {
    const w = cfg.worklist; const aet = /^[A-Za-z0-9_.-]{1,16}$/;
    if (!aet.test(w.calledAet) || !aet.test(w.callingAet) || !Number.isInteger(w.port) || w.port < 1 || w.port > 65535 || !w.host) throw new DomainError("PACS_CONFIG", "worklist AE titles are 1 to 16 characters; host and port are required");
  }
  return cfg;
}

export interface ResolvedPacs {
  baseUrl: string; timeoutMs: number; maxResponseBytes: number;
  authorization?: string; ca?: string; cert?: string; key?: string; servername?: string;
}
/** Resolves every reference at call time (never cached on the config row). */
export async function resolvePacsConnection(orgId: string, cfg: PacsConnectionConfig, secrets: SecretStore, policy: PacsPolicy = DEFAULT_POLICY): Promise<ResolvedPacs> {
  validatePacsConfig(cfg, policy, orgId);
  const r: ResolvedPacs = { baseUrl: cfg.baseUrl.replace(/\/$/, ""), timeoutMs: cfg.timeoutMs ?? 15_000, maxResponseBytes: cfg.maxResponseBytes ?? 512 * 1024 * 1024, servername: cfg.tls?.servername };
  if (cfg.auth.type === "basic") r.authorization = "Basic " + Buffer.from(`${await secrets.resolve(orgId, cfg.auth.usernameRef)}:${await secrets.resolve(orgId, cfg.auth.passwordRef)}`).toString("base64");
  else if (cfg.auth.type === "bearer") r.authorization = "Bearer " + (await secrets.resolve(orgId, cfg.auth.tokenRef));
  if (cfg.tls?.caRef) r.ca = await secrets.resolve(orgId, cfg.tls.caRef);
  if (cfg.tls?.clientCertRef && cfg.tls.clientKeyRef) { r.cert = await secrets.resolve(orgId, cfg.tls.clientCertRef); r.key = await secrets.resolve(orgId, cfg.tls.clientKeyRef); }
  return r;
}

/** Operational logging with a closed field set: a caller cannot attach free text, so a patient name or accession cannot leak by mistake. */
export interface PacsLogger { event(name: "pacs.request" | "pacs.error", f: { op: string; status?: number; code?: string; ms: number }): void }
export const nullLogger: PacsLogger = { event() {} };

export interface HttpResult { status: number; headers: http.IncomingHttpHeaders; body: Buffer; op: string; ms: number }
interface CallOpts { op: string; method: "GET" | "POST" | "PUT"; path: string; query?: [string, string][]; headers?: Record<string, string>; body?: Buffer; accept?: string }

function mapNetworkError(e: unknown): DomainError {
  const code = (e as { code?: string })?.code ?? "";
  if (e instanceof DomainError) return e;
  if (/^(ERR_TLS|ERR_SSL|CERT_|DEPTH_ZERO|UNABLE_TO_VERIFY|SELF_SIGNED|ERR_SSL)/.test(code) || /certificate|tls|ssl/i.test((e as Error)?.message ?? "") && code !== "ECONNRESET") return new DomainError("PACS_TLS", "TLS verification failed (certificate not trusted or hostname mismatch)");
  return new DomainError("PACS_UNAVAILABLE", "archive not reachable");
}

export class DicomWebClient {
  private readonly r: ResolvedPacs; private readonly log: PacsLogger;
  constructor(resolved: ResolvedPacs, log: PacsLogger = nullLogger) { this.r = resolved; this.log = log; }

  private call(o: CallOpts): Promise<HttpResult> {
    const started = Date.now();
    const url = new URL(this.r.baseUrl + o.path);
    for (const [k, v] of o.query ?? []) url.searchParams.append(k, v);
    const lib = url.protocol === "https:" ? https : http;
    return new Promise<HttpResult>((resolve, reject) => {
      let settled = false;
      const done = (err: DomainError | null, res?: HttpResult) => {
        if (settled) return; settled = true; clearTimeout(timer);
        const ms = Date.now() - started;
        if (err) { this.log.event("pacs.error", { op: o.op, code: err.code, ms }); reject(err); } else { this.log.event("pacs.request", { op: o.op, status: res!.status, ms }); resolve(res!); }
      };
      const headers: Record<string, string> = { accept: o.accept ?? "application/dicom+json", ...(this.r.authorization ? { authorization: this.r.authorization } : {}), ...o.headers };
      if (o.body) headers["content-length"] = String(o.body.length);
      const req = lib.request(url, {
        method: o.method, headers, ca: this.r.ca, cert: this.r.cert, key: this.r.key, servername: this.r.servername, rejectUnauthorized: true,
        lookup: (host, opts, cb) => dns.lookup(host, opts as dns.LookupOptions, (err, address, family) => {
          if (err) return cb(err, address as never, family as never);
          const list = Array.isArray(address) ? address : [{ address, family }];
          if ((list as { address: string }[]).some((a) => isForbiddenAddress(a.address))) return cb(Object.assign(new Error("forbidden address"), { code: "KX_FORBIDDEN_ADDRESS" }) as never, "" as never, 0 as never);
          cb(null, address as never, family as never);
        }),
      }, (res) => {
        const chunks: Buffer[] = []; let size = 0;
        res.on("data", (c: Buffer) => { size += c.length; if (size > this.r.maxResponseBytes) { res.destroy(); done(new DomainError("PACS_REJECTED", "response exceeds the size limit")); return; } chunks.push(c); });
        res.on("end", () => done(null, { status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks), op: o.op, ms: Date.now() - started }));
        res.on("error", (e) => done(mapNetworkError(e)));
        res.on("aborted", () => done(new DomainError("PACS_UNAVAILABLE", "archive closed the connection")));
      });
      const timer = setTimeout(() => { req.destroy(); done(new DomainError("PACS_TIMEOUT", "archive did not answer in time")); }, this.r.timeoutMs);
      req.on("error", (e) => done((e as { code?: string }).code === "KX_FORBIDDEN_ADDRESS" ? new DomainError("PACS_CONFIG", "this address range is not allowed") : mapNetworkError(e)));
      if (o.body) req.write(o.body);
      req.end();
    });
  }

  /** Status policy shared by all operations. The response body is never copied into an error. */
  private check(res: HttpResult, ok: number[] = [200]): HttpResult {
    if (ok.includes(res.status)) return res;
    const fail = (e: DomainError): never => { this.log.event("pacs.error", { op: res.op, code: e.code, ms: res.ms }); throw e; };
    if (res.status === 401 || res.status === 403) return fail(new DomainError("PACS_AUTH", "archive rejected the credentials"));
    if (res.status === 404) return fail(new DomainError("PACS_NOT_FOUND", "not found in the archive"));
    if (res.status >= 500 || res.status === 429 || res.status === 408) return fail(new DomainError("PACS_UNAVAILABLE", `archive error ${res.status}`));
    return fail(new DomainError("PACS_REJECTED", `archive refused the request (${res.status})`));
  }

  private async qido(op: string, path: string, query: [string, string][]): Promise<Record<string, any>[]> {
    const res = this.check(await this.call({ op, method: "GET", path, query }), [200, 204]);
    if (res.status === 204 || res.body.length === 0) return [];
    try { const j = JSON.parse(res.body.toString("utf8")); return Array.isArray(j) ? j : []; } catch { throw new DomainError("PACS_REJECTED", "archive answered with something that is not DICOM JSON"); }
  }
  /** QIDO-RS study search. Query values are sent but never logged. */
  searchStudies(q: { accessionNumber?: string; patientId?: string; studyInstanceUid?: string; studyDate?: string; limit?: number; offset?: number } = {}): Promise<Record<string, any>[]> {
    const query: [string, string][] = [["includefield", "00080061"], ["includefield", "00201206"], ["includefield", "00201208"], ["includefield", "00100020"]];
    if (q.accessionNumber) query.push(["AccessionNumber", q.accessionNumber]);
    if (q.patientId) { query.push(["PatientID", q.patientId]); for (const f of ["00080020", "00081030", "00080050"]) query.push(["includefield", f]); }
    if (q.studyInstanceUid) { assertUid(q.studyInstanceUid); query.push(["StudyInstanceUID", q.studyInstanceUid]); for (const f of ["00100010", "00100030", "00100040", "00080020", "00080030"]) query.push(["includefield", f]); }
    if (q.studyDate) { query.push(["StudyDate", q.studyDate]); for (const f of ["00080020", "00081030", "00080050"]) query.push(["includefield", f]); }
    if (q.limit) query.push(["limit", String(q.limit)]); if (q.offset) query.push(["offset", String(q.offset)]);
    return this.qido("qido.studies", "/studies", query);
  }
  /** Patient and study attributes exactly as the archive holds them, so an attached report matches the images' identity. */
  async studyIdentity(studyUid: string): Promise<{ studyInstanceUid: string; accessionNumber: string; patientId: string; patientName: string; patientBirthDate?: string; patientSex?: string; studyDateTime: string } | null> {
    const r = (await this.searchStudies({ studyInstanceUid: studyUid }))[0]; if (!r) return null;
    const d = jstr(r, "00080020") || "19700101", t = (jstr(r, "00080030") || "000000").slice(0, 6).padEnd(6, "0");
    return { studyInstanceUid: studyUid, accessionNumber: jstr(r, "00080050"), patientId: jstr(r, "00100020"), patientName: jstr(r, "00100010"), patientBirthDate: jstr(r, "00100030") || undefined, patientSex: jstr(r, "00100040") || undefined,
      studyDateTime: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T${t.slice(0, 2)}:${t.slice(2, 4)}:${t.slice(4, 6)}Z` };
  }
  searchSeries(studyUid: string) { assertUid(studyUid); return this.qido("qido.series", `/studies/${studyUid}/series`, []); }
  searchInstances(studyUid: string, seriesUid?: string, sopUid?: string) {
    assertUid(studyUid); if (seriesUid) assertUid(seriesUid); if (sopUid) assertUid(sopUid);
    return this.qido("qido.instances", seriesUid ? `/studies/${studyUid}/series/${seriesUid}/instances` : `/studies/${studyUid}/instances`, sopUid ? [["SOPInstanceUID", sopUid]] : []);
  }
  /** Cheap connectivity and credential probe: a one-row study search. */
  async ping(): Promise<{ ok: true; ms: number }> { const t = Date.now(); await this.searchStudies({ limit: 1 }); return { ok: true, ms: Date.now() - t }; }

  /** Read-only pass-through for the viewer proxy. The caller has already restricted the path to one study. */
  async passthrough(path: string, query: [string, string][], accept?: string): Promise<HttpResult> {
    return this.check(await this.call({ op: "proxy.get", method: "GET", path, query, accept: accept ?? "*/*" }), [200, 204]);
  }
  /** WADO-RS: all instances of a study as DICOM Part 10 buffers. */
  async retrieveStudy(studyUid: string): Promise<Buffer[]> {
    assertUid(studyUid);
    const res = this.check(await this.call({ op: "wado.study", method: "GET", path: `/studies/${studyUid}`, accept: 'multipart/related; type="application/dicom"' }));
    const ct = String(res.headers["content-type"] ?? "");
    const b = /boundary="?([^";]+)"?/i.exec(ct)?.[1];
    if (!b) throw new DomainError("PACS_REJECTED", "archive did not answer with a multipart body");
    return parseMultipart(res.body, b).map((p) => p.body);
  }
  async retrieveMetadata(studyUid: string): Promise<Record<string, any>[]> {
    assertUid(studyUid);
    const res = this.check(await this.call({ op: "wado.metadata", method: "GET", path: `/studies/${studyUid}/metadata` }));
    try { return JSON.parse(res.body.toString("utf8")); } catch { throw new DomainError("PACS_REJECTED", "archive answered with something that is not DICOM JSON"); }
  }
  /** STOW-RS: stores Part 10 objects. A partial failure is reported per instance, never swallowed. */
  async store(objects: Buffer[], studyUid?: string): Promise<{ stored: number; failed: number }> {
    if (!objects.length) return { stored: 0, failed: 0 };
    if (studyUid) assertUid(studyUid);
    const boundary = "kxstow" + randomUUID().replace(/-/g, "");
    const parts: Buffer[] = [];
    for (const o of objects) parts.push(Buffer.from(`--${boundary}\r\nContent-Type: application/dicom\r\n\r\n`), o, Buffer.from("\r\n"));
    parts.push(Buffer.from(`--${boundary}--\r\n`));
    const res = this.check(await this.call({ op: "stow.store", method: "POST", path: studyUid ? `/studies/${studyUid}` : "/studies", body: Buffer.concat(parts), headers: { "content-type": `multipart/related; type="application/dicom"; boundary=${boundary}` } }), [200, 202, 409]);
    let j: Record<string, any> = {}; try { j = JSON.parse(res.body.toString("utf8") || "{}"); } catch { /* some servers answer with no body */ }
    const failed = Array.isArray(j["00081198"]?.Value) ? j["00081198"].Value.length : 0;
    const stored = Array.isArray(j["00081199"]?.Value) ? j["00081199"].Value.length : Math.max(0, objects.length - failed);
    if (res.status === 409 && stored === 0) throw new DomainError("PACS_REJECTED", "archive refused every object");
    return { stored, failed };
  }
}

function assertUid(u: string) { if (!isDicomUid(u)) throw new DomainError("PACS_REJECTED", "invalid DICOM UID"); }

export function parseMultipart(body: Buffer, boundary: string): { headers: Record<string, string>; body: Buffer }[] {
  const out: { headers: Record<string, string>; body: Buffer }[] = [];
  const delim = Buffer.from(`--${boundary}`);
  let pos = body.indexOf(delim);
  while (pos !== -1) {
    const after = pos + delim.length;
    if (body.subarray(after, after + 2).toString() === "--") break;
    const headEnd = body.indexOf("\r\n\r\n", after); if (headEnd === -1) break;
    const headers: Record<string, string> = {};
    for (const line of body.subarray(after, headEnd).toString("latin1").split("\r\n")) { const i = line.indexOf(":"); if (i > 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim(); }
    const next = body.indexOf(Buffer.concat([Buffer.from("\r\n"), delim]), headEnd + 4);
    const end = next === -1 ? body.length : next;
    out.push({ headers, body: body.subarray(headEnd + 4, end) });
    pos = next === -1 ? -1 : next + 2;
  }
  return out;
}

const jv = (o: Record<string, any>, t: string): any => o?.[t]?.Value?.[0];
const jstr = (o: Record<string, any>, t: string): string => { const v = jv(o, t); return v === undefined || v === null ? "" : typeof v === "object" ? String(v.Alphabetic ?? "") : String(v); };

/** PACS port over DICOMweb. `supports` states only what this client actually performs. */
export class DicomWebPacsAdapter implements PacsAdapter {
  readonly name = "dicomweb";
  readonly supports = ["QIDO-RS", "WADO-RS", "STOW-RS"] as const;
  readonly client: DicomWebClient;
  constructor(client: DicomWebClient) { this.client = client; }

  async store(i: InstanceInput): Promise<{ stored: boolean; duplicate: boolean }> {
    if (!i.bytes) throw new DomainError("PACS_CONFIG", "instance bytes are required for a real archive");
    const existing = await this.client.searchInstances(i.studyInstanceUid, i.seriesInstanceUid, i.sopInstanceUid).catch((e) => { if ((e as DomainError).code === "PACS_NOT_FOUND") return []; throw e; });
    if (existing.length) return { stored: false, duplicate: true };
    const r = await this.client.store([Buffer.from(i.bytes)], i.studyInstanceUid);
    if (r.failed || !r.stored) throw new DomainError("PACS_REJECTED", "archive did not accept the instance");
    return { stored: true, duplicate: false };
  }
  async findStudiesByAccession(accessionNumber: string): Promise<StudyRef[]> {
    const rows = await this.client.searchStudies({ accessionNumber });
    return rows.map((r) => ({
      studyInstanceUid: jstr(r, "0020000D"), accessionNumber: jstr(r, "00080050"), patientKey: jstr(r, "00100020") || "UNKNOWN",
      modality: Array.isArray(r["00080061"]?.Value) ? r["00080061"].Value.join("\\") : "OT",
      seriesCount: Number(jv(r, "00201206") ?? 0), instanceCount: Number(jv(r, "00201208") ?? 0),
    })).filter((s) => s.studyInstanceUid);
  }
  /** QIDO-RS study search for one StudyDate. */
  async findStudiesByDate(date: string): Promise<ArchiveStudy[]> {
    const rows = await this.client.searchStudies({ studyDate: date.replaceAll("-", ""), limit: STUDY_DAY_LIMIT });
    return rows.map((r) => ({
      studyInstanceUid: jstr(r, "0020000D"), accessionNumber: jstr(r, "00080050"), patientKey: jstr(r, "00100020") || "UNKNOWN",
      modality: Array.isArray(r["00080061"]?.Value) ? r["00080061"].Value.join("\\") : "OT",
      seriesCount: Number(jv(r, "00201206") ?? 0), instanceCount: Number(jv(r, "00201208") ?? 0), studyDate: date, description: jstr(r, "00081030") || null,
    })).filter((s) => s.studyInstanceUid);
  }
  /** R01: QIDO-RS patient-level study search (PatientID = the organisation-local patient key the worklist gave the modality). */
  async findStudiesByPatient(patientKey: string, o: { limit?: number } = {}): Promise<ArchiveStudy[]> {
    const rows = await this.client.searchStudies({ patientId: patientKey, limit: Math.min(o.limit ?? 200, 500) });
    const date = (v: string) => (/^\d{8}$/.test(v) ? `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}` : null);
    return rows.map((r) => ({
      studyInstanceUid: jstr(r, "0020000D"), accessionNumber: jstr(r, "00080050"), patientKey: jstr(r, "00100020") || "UNKNOWN",
      modality: Array.isArray(r["00080061"]?.Value) ? r["00080061"].Value.join("\\") : "OT",
      seriesCount: Number(jv(r, "00201206") ?? 0), instanceCount: Number(jv(r, "00201208") ?? 0), studyDate: date(jstr(r, "00080020")), description: jstr(r, "00081030") || null,
    })).filter((s) => s.studyInstanceUid && s.patientKey === patientKey);
  }
}

// -------- viewer launch (OHIF-style) --------
export function validateViewerTemplate(t: string, policy: PacsPolicy = DEFAULT_POLICY): void {
  if (!t.includes("{studyUid}")) throw new DomainError("PACS_CONFIG", "viewer template needs {studyUid}");
  let u: URL; try { u = new URL(t.replace(/\{studyUid\}/g, "1.2.3").replace(/\{token\}/g, "x")); } catch { throw new DomainError("PACS_CONFIG", "viewer template is not a valid URL"); }
  if (u.username || u.password) throw new DomainError("PACS_CONFIG", "viewer template must not carry credentials");
  if (u.protocol !== "https:" && !(u.protocol === "http:" && isLoopback(u.hostname) && policy.allowInsecureLoopback)) throw new DomainError("PACS_CONFIG", "viewer must be served over HTTPS");
  if (/\{(?!studyUid\}|token\})[^}]*\}/.test(t)) throw new DomainError("PACS_CONFIG", "only {studyUid} and {token} are supported placeholders");
}
/** Only DICOM UIDs go into the URL. No patient name, id or accession ever does (the URL ends up in browser history and proxy logs). */
export function buildViewerUrl(template: string, studyUid: string, token?: string): string {
  assertUid(studyUid); validateViewerTemplate(template, { ...DEFAULT_POLICY, allowInsecureLoopback: true });
  if (template.includes("{token}") && !token) throw new DomainError("PACS_CONFIG", "this viewer template needs an access token");
  return template.replace(/\{studyUid\}/g, encodeURIComponent(studyUid)).replace(/\{token\}/g, encodeURIComponent(token ?? ""));
}
