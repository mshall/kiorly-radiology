import type { ModalityId } from "@kiorly/radiology-domain";
import { DomainError } from "@kiorly/radiology-domain";
import { requirePermission } from "./auth.ts";
import type { Principal } from "./auth.ts";
import type { Deps } from "./deps.ts";
import { requireFeature } from "./pacs-integration.ts";
import { getConfig } from "./setup.ts";
import { rowToCredential } from "./credentials.ts";
import { proposeFromRegister, type RegisterReader } from "./reading-eligibility.ts";

/** V6 Wave 3: radiologist reading assignment proposals (flag radiology.reading_assignment, launch-locked OFF). */
export const FLAG_READING_ASSIGNMENT = "radiology.reading_assignment";

const RAD_ROLE = /radiologist/i;

export function readingQueueApi(d: Deps) {
  const { db } = d;

  async function readingAssignmentProposal(p: Principal, examId: string) {
    requirePermission(p, "radiology.report");
    return db.tenant(p.orgId, async (c) => {
      await requireFeature(c, p.orgId, FLAG_READING_ASSIGNMENT);
      const exam = (await c.query("select id, modality, state from exams where org_id=$1 and id=$2", [p.orgId, examId])).rows[0];
      if (!exam) throw new DomainError("NOT_FOUND", "exam");
      const modality = exam.modality as ModalityId;
      const day = d.now().slice(0, 10);
      const startMin = 8 * 60;
      const endMin = startMin + 30;
      const modalityMap = await getConfig<Record<string, ModalityId[]>>(c, p.orgId, "staff_reading_modalities", {});
      const onLeave = new Set((await getConfig<string[]>(c, p.orgId, "staff_on_leave", [])).map(String));
      const staff = (await c.query("select id, role from staff_links where org_id=$1 and status='ACTIVE'", [p.orgId])).rows.filter((r) => RAD_ROLE.test(String(r.role)));
      const openReads = new Map((await c.query(`select r.assignee, count(*)::int n from reports r join report_versions v on v.report_id=r.id and v.version_no=r.current_version
        where r.org_id=$1 and v.state in ('DRAFT','IN_REVIEW') group by r.assignee`, [p.orgId])).rows.map((r) => [r.assignee as string, Number(r.n)]));
      const credRows = (await c.query("select * from staff_credentials where org_id=$1", [p.orgId])).rows.map(rowToCredential);
      const credByStaff = new Map<string, ReturnType<typeof rowToCredential>[]>();
      for (const cr of credRows) {
        const list = credByStaff.get(cr.staffRef) ?? [];
        list.push(cr);
        credByStaff.set(cr.staffRef, list);
      }
      const readers: RegisterReader[] = staff.map((s) => {
        const id = s.id as string;
        const modalities = modalityMap[id]?.length ? modalityMap[id]! : [modality];
        return {
          staffRef: id,
          modalities,
          credentials: credByStaff.get(id) ?? [],
          openReads: openReads.get(id) ?? 0,
          onDuty: onLeave.has(id) ? [] : [{ fromMin: 0, toMin: 24 * 60 }],
          onLeave: onLeave.has(id),
          maxWeeklyMinutes: 2400,
        };
      });
      const proposal = proposeFromRegister({ examId, orgRef: p.orgId, modality, day, startMin, endMin }, readers);
      return { examId, modality, examState: exam.state, ...proposal, note: "A proposal only. A person accepts it; qualification is never overridden by workload." };
    });
  }

  return { readingAssignmentProposal };
}