/**
 * The Kiorly Radiology Engine (KRE): one engine, 18 internal domain modules (founder addendum, section 2).
 * `status` is honest: IMPLEMENTED means code AND tests in this repo; DEFINED means contract/types only; PLANNED means backlog.
 */
export type ModuleStatus = "IMPLEMENTED" | "PARTIAL" | "DEFINED" | "PLANNED";
export interface EngineModule { id: string; title: string; files: string[]; status: ModuleStatus; backlog: string }

export const KRE_MODULES: EngineModule[] = [
  { id: "examination-management", title: "Radiology examination management", files: ["machines.ts", "guards.ts"], status: "PARTIAL", backlog: "R-P0-2" },
  { id: "imaging-order-orchestration", title: "Imaging order orchestration (referrals, multi-exam, partial fulfilment)", files: ["referral.ts"], status: "PARTIAL", backlog: "R-P0-2" },
  { id: "examination-lifecycle", title: "Examination lifecycle management (five separate state machines)", files: ["state-machine.ts", "machines.ts"], status: "IMPLEMENTED", backlog: "R-P0-1" },
  { id: "modality-management", title: "Imaging modality management", files: ["modalities.ts"], status: "IMPLEMENTED", backlog: "R-P0-1" },
  { id: "resource-scheduling", title: "Radiology-specific resource scheduling", files: ["scheduling.ts"], status: "PARTIAL", backlog: "R-P0-4" },
  { id: "radiologist-worklist", title: "Radiologist worklist management (reading-assignment rules only: proposals, eligibility is a hard constraint; no queue, route or screen yet)", files: ["reading-assignment.ts"], status: "PARTIAL", backlog: "R-P0-6" },
  { id: "study-management", title: "Medical imaging study management", files: ["pacs.ts"], status: "PARTIAL", backlog: "R-P0-5" },
  { id: "pacs-integration", title: "PACS integration (vendor-neutral port)", files: ["pacs.ts"], status: "PARTIAL", backlog: "R-P0-5" },
  { id: "dicom-dicomweb", title: "DICOM and DICOMweb integration", files: [], status: "PLANNED", backlog: "R-P0-5" },
  { id: "equipment-integration", title: "Medical equipment integration (Edge Gateway)", files: [], status: "PLANNED", backlog: "R-P1-1" },
  { id: "report-management", title: "Clinical report management", files: ["reporting.ts"], status: "IMPLEMENTED", backlog: "R-P0-3" },
  { id: "report-versioning-signing", title: "Clinical report versioning and signing", files: ["reporting.ts"], status: "IMPLEMENTED", backlog: "R-P0-3" },
  { id: "quality-control", title: "Quality-control management", files: ["machines.ts"], status: "DEFINED", backlog: "R-P0-7" },
  { id: "safety-screening", title: "Clinical safety screening", files: ["screening.ts"], status: "IMPLEMENTED", backlog: "R-P0-2" },
  { id: "critical-findings", title: "Critical findings escalation", files: ["reporting.ts"], status: "IMPLEMENTED", backlog: "R-P0-3" },
  { id: "secure-image-access", title: "Secure medical image access", files: [], status: "PLANNED", backlog: "R-P0-5" },
  { id: "teleradiology-second-opinion", title: "Teleradiology and second-opinion workflows", files: [], status: "PLANNED", backlog: "R-P1-2" },
  { id: "radiology-analytics", title: "Radiology-specific analytics", files: [], status: "PLANNED", backlog: "R-P0-9" },
];
