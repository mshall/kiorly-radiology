import { DomainError } from "@kiorly/radiology-domain";
import { requirePermission } from "./auth.ts";
import type { Principal } from "./auth.ts";
import { audit } from "./db.ts";
import type { Deps } from "./deps.ts";
import { requireFeature } from "./pacs-integration.ts";

/**
 * R12 screening programme tracking (mammography first): built on the coded assessments (R02) and their follow-ups (only where the centre has approved
 * rules) and the follow-up reminders (S07). The programme view gives, for a period, the coded screening assessments per category, the recall rate
 * (category 0 = called back for additional imaging), and every open recall (0) and short-interval follow-up (3) with its due date and whether it is
 * overdue, so nobody falls through; closed ones show their outcome. A printable recall letter (Arabic or English) tells the patient that further imaging
 * is recommended and by when, with no category or finding on it. Figures are the centre's own, not a benchmark. radiology.screening_programme ON.
 */
export const FLAG_SCREENING = "radiology.screening_programme";
const SCHEMES = ["BIRADS", "LUNGRADS"];
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const day = (v: unknown) => (v ? new Date(v as string).toLocaleDateString("en-CA") : null);
const L = {
  en: { title: "Follow-up imaging", dear: "Dear", body: "Your recent examination at {org} needs further imaging. Please book it by {date}. If you have already booked, thank you.", call: "Bring this letter and your previous images. If you have questions, contact the centre.", date: "Date" },
  ar: { title: "متابعة بالأشعة", dear: "عزيزنا/عزيزتنا", body: "يحتاج فحصك الأخير في {org} إلى تصوير إضافي. يُرجى الحجز قبل {date}. إذا كنت قد حجزت بالفعل فشكرًا لك.", call: "أحضر هذا الخطاب وصورك السابقة. للاستفسار تواصل مع المركز.", date: "التاريخ" },
} as const;

export function screeningProgrammeApi(d: Deps) {
  const { db } = d;
  async function screeningProgramme(p: Principal, q: { scheme?: string; from?: string; to?: string } = {}) {
    requirePermission(p, "radiology.view");
    const scheme = q.scheme ?? "BIRADS"; if (!SCHEMES.includes(scheme)) throw new DomainError("INVALID_INPUT", `scheme is one of ${SCHEMES.join(", ")}`);
    const to = q.to ?? d.now().slice(0, 10), from = q.from ?? new Date(Date.parse(to) - 365 * 86_400_000).toISOString().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) throw new DomainError("INVALID_INPUT", "from and to are YYYY-MM-DD, from before to");
    const today = d.now().slice(0, 10);
    return db.tenant(p.orgId, async (c) => {
      await requireFeature(c, p.orgId, FLAG_SCREENING);
      // the latest signed or released version of each report in the period carrying a coded assessment of this scheme
      const coded = (await c.query(`select distinct on (v.report_id) v.report_id, v.data->'content'->'structured'->>'category' category from report_versions v
        where v.org_id=$1 and v.state in ('SIGNED','RELEASED') and v.data->'content'->'structured'->>'scheme'=$2 and (v.data->'seal'->>'signedAt')::date between $3 and $4 order by v.report_id, v.version_no desc`, [p.orgId, scheme, from, to])).rows;
      const byCategory: Record<string, number> = {}; for (const r of coded) byCategory[r.category] = (byCategory[r.category] ?? 0) + 1;
      const recalls = byCategory["0"] ?? 0;
      const fu = (await c.query("select * from report_followups where org_id=$1 and scheme=$2 and category in ('0','3') order by due_on nulls last limit 1000", [p.orgId, scheme])).rows;
      const items = fu.map((r) => ({ followupId: r.id, patientKey: r.patient_key, category: r.category, action: r.action, dueOn: day(r.due_on), status: r.status, overdue: r.status === "OPEN" && !!r.due_on && day(r.due_on)! < today, outcomeReason: r.outcome_reason }));
      return { scheme, from, to, assessments: coded.length, byCategory, recallRate: coded.length ? Math.round((recalls / coded.length) * 10_000) / 10_000 : null,
        open: items.filter((x) => x.status === "OPEN"), overdue: items.filter((x) => x.overdue).length, closed: items.filter((x) => x.status !== "OPEN") };
    });
  }
  /** A printable recall letter for one open follow-up (HTML, strict CSP, no script); audited. */
  async function recallLetter(p: Principal, followupId: string, lang: "en" | "ar" = "en") {
    requirePermission(p, "radiology.register");
    if (lang !== "en" && lang !== "ar") throw new DomainError("INVALID_INPUT", "lang is en or ar");
    return db.tenant(p.orgId, async (c) => {
      await requireFeature(c, p.orgId, FLAG_SCREENING);
      const f = (await c.query("select * from report_followups where org_id=$1 and id=$2", [p.orgId, followupId])).rows[0]; if (!f) throw new DomainError("NOT_FOUND", "follow-up");
      if (f.status !== "OPEN" || !f.due_on) throw new DomainError("INVALID_TRANSITION", "a letter is for an open follow-up with a due date");
      const org = (await c.query("select name from organizations where id=$1", [p.orgId])).rows[0]?.name ?? "";
      const pt = (await c.query("select full_name from patients where patient_key=$1", [f.patient_key])).rows[0]?.full_name ?? "";
      const t = L[lang]; const due = day(f.due_on)!;
      const html = `<!doctype html><html lang="${lang}" dir="${lang === "ar" ? "rtl" : "ltr"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${t.title}</title>
<style>body{font:16px/1.6 system-ui,"Segoe UI",Tahoma,"Noto Naskh Arabic",sans-serif;color:#1b1f3b;background:#fff;margin:0;padding:32px}main{max-width:680px;margin:auto}h1{color:#3730a3;font-size:1.4rem}@media print{body{padding:0}}</style></head>
<body><main><h1>${esc(org)} · ${t.title}</h1><p>${t.date}: ${esc(d.now().slice(0, 10))}</p><p>${t.dear} ${esc(pt)},</p><p>${esc(t.body.replace("{org}", org).replace("{date}", due))}</p><p>${t.call}</p></main></body></html>`;
      await audit(c, p.orgId, p.userId, "RECALL_LETTER_PRINTED", "followup", followupId, { lang });
      return { contentType: "text/html; charset=utf-8", body: Buffer.from(html) };
    });
  }
  return { screeningProgramme, recallLetter };
}
