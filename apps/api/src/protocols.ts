import { DomainError } from "@kiorly/radiology-domain";
import { requirePermission } from "./auth.ts";
import type { Principal } from "./auth.ts";
import { audit } from "./db.ts";
import type { Tx } from "./db.ts";
import type { Deps } from "./deps.ts";
import { featureOn } from "./pacs-integration.ts";

/**
 * R04 protocolling: for the modalities the centre lists (typically MR and CT), a radiologist approves or changes the scan protocol from the centre's own
 * library before the examination starts; the technologist sees it on the exam. A protocol with contrast on an exam screened without contrast facts is
 * flagged so the contrast safety questions are asked (R05). Changing an approved protocol needs a reason and keeps the history.
 * The library is the centre's clinical content (none ships). radiology.protocolling ON by default; without a `protocols` config nothing is required.
 */
export const FLAG_PROTOCOL = "radiology.protocolling";
export interface ProtocolDef { code: string; modality: string; name: { en: string; ar: string }; contrast: boolean }
export interface ProtocolConfig { required: string[]; library: ProtocolDef[] }
export function checkProtocolConfig(v: unknown): void {
  const c = v as ProtocolConfig; const bad = (m: string) => { throw new DomainError("INVALID_CONFIG", `protocols: ${m}`); };
  if (!c || !Array.isArray(c.required) || c.required.some((m) => typeof m !== "string") || !Array.isArray(c.library) || c.library.length > 500) bad("{ required: [modality], library: [...] }");
  const seen = new Set<string>();
  for (const p of c.library) {
    if (!p || typeof p.code !== "string" || !/^[A-Za-z0-9._-]{1,40}$/.test(p.code) || typeof p.modality !== "string" || typeof p.contrast !== "boolean") bad("each protocol has a code, a modality and contrast true or false");
    if (typeof p.name?.en !== "string" || !p.name.en.trim() || typeof p.name?.ar !== "string" || !p.name.ar.trim()) bad(`${p.code} needs an English and an Arabic name`);
    if (seen.has(p.code)) bad(`${p.code} is listed twice`); seen.add(p.code);
  }
  for (const m of c.required) if (!c.library.some((p) => p.modality === m)) bad(`${m} is required but has no protocol in the library`);
}
async function config(c: Tx, orgId: string): Promise<ProtocolConfig> {
  return ((await c.query("select value from config_versions where org_id=$1 and key='protocols' order by version desc limit 1", [orgId])).rows[0]?.value as ProtocolConfig | undefined) ?? { required: [], library: [] };
}
/** Blocker for startExam: PROTOCOL_NOT_APPROVED when the feature is on, the modality needs a protocol and none is approved. */
export async function protocolBlocker(c: Tx, orgId: string, ex: { id: string; modality: string }): Promise<string | null> {
  if (!(await featureOn(c, orgId, FLAG_PROTOCOL))) return null;
  if (!(await config(c, orgId)).required.includes(ex.modality)) return null;
  return (await c.query("select 1 from exam_protocols where org_id=$1 and exam_id=$2", [orgId, ex.id])).rowCount ? null : "PROTOCOL_NOT_APPROVED";
}
const OPEN_STATES = ["AWAITING_SCREENING", "SCREENING_HOLD", "IDENTITY_HOLD", "SCREENED", "SCHEDULED_ON_EQUIPMENT", "RESCHEDULE_REQUIRED"];

export function protocolsApi(d: Deps) {
  const { db } = d;
  const view = (r: Record<string, any> | undefined, lib: ProtocolDef[]) => r ? { protocolCode: r.protocol_code, name: lib.find((p) => p.code === r.protocol_code)?.name ?? null, contrast: r.contrast, note: r.note, decidedBy: r.decided_by, decidedAt: new Date(r.decided_at).toISOString(), changes: (r.history as unknown[]).length } : null;
  async function protocolWorklist(p: Principal) {
    requirePermission(p, "radiology.report");
    return db.tenant(p.orgId, async (c) => {
      if (!(await featureOn(c, p.orgId, FLAG_PROTOCOL))) return { items: [] };
      const cfg = await config(c, p.orgId); if (!cfg.required.length) return { items: [] };
      const rows = (await c.query("select e.id, e.accession, e.modality, e.state, b.starts_at, s.code service_code from exams e join bookings b on b.id=e.booking_id join services s on s.id=b.service_id where e.org_id=$1 and e.modality = any($2) and e.state = any($3) and not exists (select 1 from exam_protocols x where x.org_id=e.org_id and x.exam_id=e.id) order by b.starts_at nulls last limit 500",
        [p.orgId, cfg.required, OPEN_STATES])).rows;
      return { items: rows.map((r) => ({ examId: r.id, accession: r.accession, modality: r.modality, serviceCode: r.service_code, state: r.state, startsAt: r.starts_at ? new Date(r.starts_at).toISOString() : null, choices: cfg.library.filter((x) => x.modality === r.modality).map((x) => ({ code: x.code, name: x.name, contrast: x.contrast })) })) };
    });
  }
  async function setProtocol(p: Principal, examId: string, i: { protocolCode?: unknown; note?: unknown; reason?: unknown }) {
    requirePermission(p, "radiology.report"); const now = d.now();
    if (typeof i.protocolCode !== "string") throw new DomainError("INVALID_INPUT", "protocolCode is required");
    if (i.note !== undefined && (typeof i.note !== "string" || i.note.length > 500)) throw new DomainError("INVALID_INPUT", "note is up to 500 characters");
    return db.tenant(p.orgId, async (c) => {
      const ex = (await c.query("select id, modality, state, screening from exams where id=$1", [examId])).rows[0]; if (!ex) throw new DomainError("NOT_FOUND", "exam");
      if (!OPEN_STATES.includes(ex.state)) throw new DomainError("INVALID_TRANSITION", `the protocol cannot change once the exam is ${ex.state}`);
      const cfg = await config(c, p.orgId); const def = cfg.library.find((x) => x.code === i.protocolCode && x.modality === ex.modality);
      if (!def) throw new DomainError("UNKNOWN_PROTOCOL", `no ${ex.modality} protocol ${i.protocolCode} in the centre's library`);
      const cur = (await c.query("select * from exam_protocols where org_id=$1 and exam_id=$2 for update", [p.orgId, examId])).rows[0];
      if (cur) {
        if (typeof i.reason !== "string" || i.reason.trim().length < 3) throw new DomainError("REASON_REQUIRED", "changing an approved protocol needs a reason");
        const history = [...(cur.history as unknown[]), { protocolCode: cur.protocol_code, decidedBy: cur.decided_by, decidedAt: new Date(cur.decided_at).toISOString(), replacedBy: p.userId, replacedAt: now, reason: i.reason.trim() }];
        await c.query("update exam_protocols set protocol_code=$3, contrast=$4, note=$5, decided_by=$6, decided_at=$7, history=$8 where org_id=$1 and exam_id=$2", [p.orgId, examId, def.code, def.contrast, i.note ?? null, p.userId, now, JSON.stringify(history)]);
      } else await c.query("insert into exam_protocols(org_id,exam_id,protocol_code,contrast,note,decided_by,decided_at) values($1,$2,$3,$4,$5,$6,$7)", [p.orgId, examId, def.code, def.contrast, i.note ?? null, p.userId, now]);
      await audit(c, p.orgId, p.userId, cur ? "PROTOCOL_CHANGED" : "PROTOCOL_APPROVED", "exam", examId, { protocolCode: def.code, contrast: def.contrast });
      const row = (await c.query("select * from exam_protocols where org_id=$1 and exam_id=$2", [p.orgId, examId])).rows[0];
      return { examId, ...view(row, cfg.library)!, contrastScreeningRequired: def.contrast && !ex.screening?.contrast };
    });
  }
  async function examProtocol(p: Principal, examId: string) {
    requirePermission(p, "radiology.view");
    return db.tenant(p.orgId, async (c) => {
      const ex = (await c.query("select id, modality from exams where id=$1", [examId])).rows[0]; if (!ex) throw new DomainError("NOT_FOUND", "exam");
      const cfg = await config(c, p.orgId);
      return { examId, required: (await featureOn(c, p.orgId, FLAG_PROTOCOL)) && cfg.required.includes(ex.modality), protocol: view((await c.query("select * from exam_protocols where org_id=$1 and exam_id=$2", [p.orgId, examId])).rows[0], cfg.library) };
    });
  }
  return { protocolWorklist, setProtocol, examProtocol };
}
