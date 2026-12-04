import type { PacsAdapter } from "@kiorly/radiology-domain";
import { centreTerminology, sameProcedureVia } from "./terminology.ts";
import { DomainError, rankPriors } from "@kiorly/radiology-domain";
import type { ModalityId } from "@kiorly/radiology-domain";
import { requirePermission } from "./auth.ts";
import type { Principal } from "./auth.ts";
import type { Deps } from "./deps.ts";

/**
 * R01 prior studies for the worklist and the report editor: earlier examinations of the same patient at this centre, ranked by relevance and recency,
 * with their stored studies and, when signed, the impression of the latest signed version (the editor's comparison). Tenant scoped; core (no flag).
 * Gap kept honest: priors held only in an external archive need a patient-level PACS query, which the PACS port does not offer yet.
 */
export function priorsApi(d: Deps, x: { pacsFor?: (orgId: string) => Promise<PacsAdapter> } = {}) {
  const { db } = d;
  async function examPriors(p: Principal, examId: string, o: { includeOther?: boolean } = {}) {
    requirePermission(p, "radiology.view");
    return db.tenant(p.orgId, async (c) => {
      const cur = (await c.query("select e.id, e.patient_key, e.modality, e.created_at, s.code from exams e join bookings b on b.id=e.booking_id join services s on s.id=b.service_id where e.id=$1", [examId])).rows[0];
      if (!cur) throw new DomainError("NOT_FOUND", "exam");
      const rows = (await c.query(`select e.id, e.modality, e.created_at, e.accession, s.code, r.id as report_id, rv.state as report_state, rv.data->'content'->>'impression' as impression, rv.data->'seal'->>'signedAt' as signed_at,
          (select coalesce(json_agg(json_build_object('studyInstanceUid', sr.study_instance_uid, 'instances', sr.instance_count)), '[]'::json) from study_refs sr where sr.exam_id=e.id) as studies
        from exams e join bookings b on b.id=e.booking_id join services s on s.id=b.service_id
        left join reports r on r.exam_id=e.id
        left join lateral (select state, data from report_versions where report_id=r.id and state in ('SIGNED','RELEASED') order by version_no desc limit 1) rv on true
        where e.patient_key=$1 and e.id<>$2 and e.created_at < $3 order by e.created_at desc limit 200`, [cur.patient_key, examId, cur.created_at])).rows;
      const ranked = rankPriors({ examId, modality: cur.modality as ModalityId, procedureCode: cur.code, performedAt: new Date(cur.created_at).toISOString() },
        rows.map((r) => ({ examId: r.id, modality: r.modality as ModalityId, procedureCode: r.code, performedAt: new Date(r.created_at).toISOString(), hasReport: !!r.report_state })), { includeOther: !!o.includeOther, sameProcedure: sameProcedureVia(await centreTerminology(c, p.orgId), p.orgId) }); // E20: same examination through the shared terminology
      const byId = new Map(rows.map((r) => [r.id as string, r]));
      const outside = (await c.query("select id, accession, modality, study_date, origin_institution, description, study_instance_uid, instance_count from outside_studies where org_id=$1 and patient_key=$2 and state='IMPORTED' order by (modality=$3) desc, study_date desc nulls last limit 50", [p.orgId, cur.patient_key, cur.modality])).rows
        .map((r) => ({ source: "OUTSIDE" as const, importId: r.id, accession: r.accession, modality: r.modality, studyDate: r.study_date ? new Date(r.study_date).toLocaleDateString("en-CA") : null, originInstitution: r.origin_institution, description: r.description, studyInstanceUid: r.study_instance_uid, instances: r.instance_count }));
      // R01: the archive's own studies for this patient (patient-level QIDO), minus what this centre already holds; never fails the priors
      let archive: { supported: boolean; error?: string; studies: unknown[] } = { supported: false, studies: [] };
      const pacs = await (x.pacsFor ?? d.pacsFor ?? (async () => d.pacs))(p.orgId).catch(() => null);
      if (pacs?.findStudiesByPatient) {
        try {
          const known = new Set((await c.query("select study_instance_uid from study_refs where org_id=$1 union select study_instance_uid from outside_studies where org_id=$1 and patient_key=$2", [p.orgId, cur.patient_key])).rows.map((r) => r.study_instance_uid as string));
          const found = (await pacs.findStudiesByPatient(cur.patient_key, { limit: 200 })).filter((s) => !known.has(s.studyInstanceUid));
          archive = { supported: true, studies: found.map((s) => ({ source: "ARCHIVE" as const, studyInstanceUid: s.studyInstanceUid, accessionNumber: s.accessionNumber || null, modality: s.modality, studyDate: s.studyDate, description: s.description, series: s.seriesCount, instances: s.instanceCount })) };
        } catch (e) { archive = { supported: true, error: (e as { code?: string }).code ?? "PACS_UNAVAILABLE", studies: [] }; }
      }
      return { examId, outside, archive, priors: ranked.map((x) => { const r = byId.get(x.examId)!; return { ...x, accession: r.accession, studies: r.studies, ...(r.report_state ? { reportId: r.report_id, reportState: r.report_state, signedAt: r.signed_at, impression: r.impression } : {}) }; }) };
    });
  }
  return { examPriors };
}
