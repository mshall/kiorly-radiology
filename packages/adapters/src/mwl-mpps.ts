import { encodePart10, tag, SOP, newUid, isDicomUid } from "./dicom.ts";
import type { Dataset, DecodedDataset } from "./dicom.ts";
import { str } from "./dicom.ts";

/**
 * DICOM Modality Worklist (MWL, C-FIND SCP) and Modality Performed Procedure Step (MPPS, N-CREATE / N-SET) design.
 *
 * Division of labour (ADR-069, ADR-073): the DICOM network endpoints (C-FIND SCP for the worklist, N-CREATE/N-SET SCP for MPPS,
 * C-STORE SCP for images) run in the Edge Gateway or in the PACS, never in the cloud API. This module is the cloud-agnostic,
 * pure part: it turns a scheduled exam into a worklist item and a performed-procedure-step message into an exam event.
 *  - Worklist items are rendered as DICOM files that an MWL server (Orthanc worklist plugin, dcm4chee, the Edge Gateway) serves.
 *  - MPPS messages are decoded by the gateway and posted to the API as the small JSON shape below; `mppsToExamEvent` decides the transition.
 * The network path (association negotiation, C-FIND against a real modality) is NOT implemented or validated here:
 * it needs a real modality or a DICOM simulator (see RAD_PACS_DRIVE_INTEGRATION.md, "What is not proven").
 */
export interface WorklistExam {
  accessionNumber: string;
  patientId: string; patientName: string; patientBirthDate?: string; patientSex?: "M" | "F" | "O";
  modality: string; scheduledStartIso: string;
  scheduledStationAet: string; scheduledStationName?: string;
  requestedProcedureId: string; procedureDescription: string;
  studyInstanceUid?: string; referringPhysician?: string;
}

const dcmDate = (iso: string) => iso.slice(0, 10).replace(/-/g, "");
const dcmTime = (iso: string) => iso.slice(11, 19).replace(/:/g, "");

/** One MWL item (the dataset a modality receives from C-FIND). The Study Instance UID is assigned here so the images that come back carry it. */
export function buildWorklistItem(e: WorklistExam): { bytes: Buffer; studyInstanceUid: string; fileName: string } {
  if (!/^[A-Za-z0-9_.-]{1,16}$/.test(e.scheduledStationAet)) throw new Error("AE title must be 1 to 16 characters of letters, digits, _ . -");
  if (!/^[A-Z]{2}$/.test(e.modality)) throw new Error("modality must be a two-letter DICOM code");
  const studyUid = e.studyInstanceUid ?? newUid();
  if (!isDicomUid(studyUid)) throw new Error("invalid Study Instance UID");
  const sps: Dataset = [
    { tag: tag(0x8, 0x60), vr: "CS", value: e.modality },
    { tag: tag(0x40, 0x1), vr: "AE", value: e.scheduledStationAet },
    { tag: tag(0x40, 0x2), vr: "DA", value: dcmDate(e.scheduledStartIso) }, { tag: tag(0x40, 0x3), vr: "TM", value: dcmTime(e.scheduledStartIso) },
    { tag: tag(0x40, 0x7), vr: "LO", value: e.procedureDescription }, { tag: tag(0x40, 0x9), vr: "SH", value: e.requestedProcedureId },
    { tag: tag(0x40, 0x10), vr: "SH", value: e.scheduledStationName ?? e.scheduledStationAet },
    { tag: tag(0x40, 0x20), vr: "CS", value: "SCHEDULED" },
  ];
  const ds: Dataset = [
    { tag: tag(0x8, 0x5), vr: "CS", value: "ISO_IR 192" },
    { tag: tag(0x8, 0x50), vr: "SH", value: e.accessionNumber },
    { tag: tag(0x8, 0x90), vr: "PN", value: e.referringPhysician ?? "" },
    { tag: tag(0x10, 0x10), vr: "PN", value: e.patientName }, { tag: tag(0x10, 0x20), vr: "LO", value: e.patientId },
    { tag: tag(0x10, 0x30), vr: "DA", value: e.patientBirthDate ?? "" }, { tag: tag(0x10, 0x40), vr: "CS", value: e.patientSex ?? "" },
    { tag: tag(0x20, 0xd), vr: "UI", value: studyUid },
    { tag: tag(0x32, 0x1060), vr: "LO", value: e.procedureDescription }, { tag: tag(0x40, 0x1001), vr: "SH", value: e.requestedProcedureId },
    { tag: tag(0x40, 0x100), vr: "SQ", value: [sps] },
  ];
  return { bytes: encodePart10(ds, SOP.MWL_FIND, newUid()), studyInstanceUid: studyUid, fileName: `${e.accessionNumber.replace(/[^A-Za-z0-9_-]/g, "_")}.wl` };
}

export type MppsStatus = "IN PROGRESS" | "COMPLETED" | "DISCONTINUED";
/** The small, PHI-free message the gateway posts after decoding an MPPS N-CREATE or N-SET. */
export interface MppsMessage { sopInstanceUid: string; status: MppsStatus; accessionNumber: string; stationAet: string; performedSeriesCount?: number; discontinuationReason?: string }
export type ExamEventFromMpps = { event: "start" | "complete_acquisition" | "mark_incomplete"; outcome?: "COMPLETE" | "INCOMPLETE" };

/** MPPS never moves an exam by itself past what the exam machine allows; an unknown status is rejected rather than guessed. */
export function mppsToExamEvent(m: MppsMessage): ExamEventFromMpps {
  if (!isDicomUid(m.sopInstanceUid)) throw new Error("invalid MPPS SOP Instance UID");
  switch (m.status) {
    case "IN PROGRESS": return { event: "start" };
    case "COMPLETED": return { event: "complete_acquisition", outcome: "COMPLETE" };
    case "DISCONTINUED": return { event: "mark_incomplete", outcome: "INCOMPLETE" };
    default: throw new Error("unknown MPPS status");
  }
}

/** Read the MPPS fields a gateway needs from a decoded dataset (N-CREATE attributes). */
export function mppsFromDataset(d: DecodedDataset, sopInstanceUid: string): MppsMessage {
  const status = str(d, tag(0x40, 0x252)); if (status !== "IN PROGRESS" && status !== "COMPLETED" && status !== "DISCONTINUED") throw new Error("missing or unknown Performed Procedure Step Status");
  return { sopInstanceUid, status, accessionNumber: str(d, tag(0x8, 0x50)) ?? "", stationAet: str(d, tag(0x40, 0x241)) ?? "" };
}
