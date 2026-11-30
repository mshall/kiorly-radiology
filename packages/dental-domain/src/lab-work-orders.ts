import { DomainError, applyEvent, newTracked, externalWorkOrderMachine, isWorkOrderOverdue, remakeCount } from "@kiorly/vertical-framework";
import type { Tracked, WorkOrderState, WorkOrderEvent, ApplyOptions } from "@kiorly/vertical-framework";
import { archIndex, toothInfo } from "./numbering.ts";

/**
 * Dental laboratory work orders: a prosthesis or appliance made by a dental technician (in-house or an outside dental lab).
 * This is NOT a pathology specimen and NOT a Kiorly Lab order: it never produces a LabOrderIssued event and never enters an LIS.
 * Biopsies go to a pathology laboratory through the PathologyOrderPort instead.
 */
export const DENTAL_WORK_ORDER_KIND = "DENTAL_PROSTHETIC_WORK_ORDER" as const;
export type ProstheticType = "CROWN" | "BRIDGE" | "INLAY" | "ONLAY" | "VENEER" | "COMPLETE_DENTURE" | "PARTIAL_DENTURE" | "IMPLANT_ABUTMENT" | "IMPLANT_CROWN" | "NIGHT_GUARD" | "ALIGNER_SET" | "RETAINER" | "SURGICAL_GUIDE";
export type LabMaterial = "ZIRCONIA" | "LITHIUM_DISILICATE" | "PFM" | "FULL_METAL" | "ACRYLIC" | "COMPOSITE" | "THERMOPLASTIC" | "TITANIUM" | "OTHER";
const VISIBLE_CERAMIC: ReadonlySet<LabMaterial> = new Set(["ZIRCONIA", "LITHIUM_DISILICATE", "PFM", "COMPOSITE"]);
const ARCH_ITEMS: ReadonlySet<ProstheticType> = new Set(["COMPLETE_DENTURE", "NIGHT_GUARD", "ALIGNER_SET", "RETAINER", "PARTIAL_DENTURE", "SURGICAL_GUIDE"]);

export interface WorkOrderItem { type: ProstheticType; teeth: number[]; arch?: "UPPER" | "LOWER"; material: LabMaterial; shade?: string; units?: number; notes?: string }
export interface DentalWorkOrder {
  kind: typeof DENTAL_WORK_ORDER_KIND;
  id: string; patientRef: string; planId?: string; planItemIds: string[];
  vendor: { kind: "IN_HOUSE" | "EXTERNAL"; vendorId: string };
  impression: { kind: "PHYSICAL" | "DIGITAL_SCAN"; fileRef?: string };
  /** Infection control before anything leaves the clinic: a physical impression must be recorded as disinfected. */
  disinfection?: { by: string; at: string; agent: string };
  dueAt: string;
  items: WorkOrderItem[];
  lifecycle: Tracked<WorkOrderState>;
}

/** Shade codes are free text the dentist chooses from the organisation's shade guide (for example A2, 3M2); only the format is checked. */
const SHADE_RE = /^[A-Za-z0-9.+\- ]{1,12}$/;

export function validateWorkOrderItems(items: readonly WorkOrderItem[]): string[] {
  const out: string[] = [];
  if (!items.length) out.push("at least one item");
  items.forEach((it, n) => {
    const tag = `item ${n + 1} (${it.type})`;
    for (const t of it.teeth) { try { toothInfo(t); } catch { out.push(`${tag}: invalid tooth ${t}`); } }
    if (ARCH_ITEMS.has(it.type)) { if (!it.arch) out.push(`${tag}: needs an arch`); }
    else if (!it.teeth.length) out.push(`${tag}: needs teeth`);
    if (it.type === "BRIDGE") {
      if (it.teeth.length < 3) out.push(`${tag}: a bridge spans at least 3 units (abutments and pontic)`);
      else if (out.length === 0) {
        const arches = new Set(it.teeth.map((t) => toothInfo(t).arch));
        const idx = it.teeth.map(archIndex).sort((a, b) => a - b);
        if (arches.size !== 1) out.push(`${tag}: bridge teeth must be in one arch`);
        else if (idx.some((v, i) => i > 0 && v !== (idx[i - 1] as number) + 1)) out.push(`${tag}: bridge teeth must be contiguous`);
      }
    }
    if ((it.type === "CROWN" || it.type === "VENEER" || it.type === "BRIDGE" || it.type === "IMPLANT_CROWN") && VISIBLE_CERAMIC.has(it.material) && !it.shade) out.push(`${tag}: shade required for tooth-coloured material`);
    if (it.shade && !SHADE_RE.test(it.shade)) out.push(`${tag}: shade format`);
  });
  return out;
}

export function draftWorkOrder(i: Omit<DentalWorkOrder, "kind" | "lifecycle">): DentalWorkOrder {
  const issues = validateWorkOrderItems(i.items);
  if (!i.vendor?.vendorId) issues.push("vendor required");
  if (Number.isNaN(Date.parse(i.dueAt))) issues.push("due date required");
  if (i.impression.kind === "DIGITAL_SCAN" && !i.impression.fileRef) issues.push("a digital scan needs its file reference");
  if (issues.length) throw new DomainError("WORK_ORDER_INVALID", issues.join("; "));
  return { ...i, kind: DENTAL_WORK_ORDER_KIND, lifecycle: newTracked(externalWorkOrderMachine, i.id) };
}

export function recordDisinfection(w: DentalWorkOrder, d: { by: string; at: string; agent: string }): DentalWorkOrder {
  if (!d.by || !d.agent) throw new DomainError("DISINFECTION_INCOMPLETE", "who and which agent");
  return { ...w, disinfection: d };
}

/** Moves the work order. Sending a physical impression without a disinfection record is refused (safety control, never a flag). */
export function workOrderEvent(w: DentalWorkOrder, e: WorkOrderEvent, o: ApplyOptions): DentalWorkOrder {
  if (e === "send" && w.impression.kind === "PHYSICAL" && !w.disinfection) throw new DomainError("DISINFECTION_REQUIRED", "record impression disinfection before sending");
  if (e === "request_remake" && !o.note?.trim()) throw new DomainError("REASON_REQUIRED", "a remake needs a reason");
  return { ...w, lifecycle: applyEvent(externalWorkOrderMachine, w.lifecycle, e, o).entity };
}

export function workOrderOverview(w: DentalWorkOrder, now: string) {
  return { id: w.id, state: w.lifecycle.state, overdue: isWorkOrderOverdue(w.lifecycle.state, w.dueAt, now), remakes: remakeCount(w.lifecycle.history), vendor: w.vendor };
}
