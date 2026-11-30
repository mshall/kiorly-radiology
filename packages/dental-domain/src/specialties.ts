/** The eight dental specialty workflows of Phase 0. Codes are stable; labels are in localization.ts. */
export type Specialty = "GENERAL" | "ORTHODONTICS" | "ENDODONTICS" | "PERIODONTICS" | "IMPLANTOLOGY" | "PROSTHODONTICS" | "PEDIATRIC" | "ORAL_SURGERY";
export const SPECIALTIES: readonly Specialty[] = ["GENERAL", "ORTHODONTICS", "ENDODONTICS", "PERIODONTICS", "IMPLANTOLOGY", "PROSTHODONTICS", "PEDIATRIC", "ORAL_SURGERY"];

export interface SpecialtyWorkflow {
  specialty: Specialty;
  /** Charts this workflow reads or writes. */
  charts: ("odontogram" | "perio" | "ortho-records" | "endo-canals" | "implant-records")[];
  /** Ordered workflow stages (a typed machine exists where marked). */
  stages: string[];
  machine?: "ortho-case" | "implant-site";
  /** Records a credentialed dentist must capture; the engine refuses completion without them. */
  requiredRecords: string[];
  usesLabWorkOrders: boolean;
  usesImaging: boolean;
}

export const SPECIALTY_WORKFLOWS: Readonly<Record<Specialty, SpecialtyWorkflow>> = {
  GENERAL: { specialty: "GENERAL", charts: ["odontogram"], stages: ["EXAM", "PLAN", "TREAT", "RECALL"], requiredRecords: ["signed-exam"], usesLabWorkOrders: false, usesImaging: true },
  ORTHODONTICS: { specialty: "ORTHODONTICS", charts: ["odontogram", "ortho-records"], stages: ["RECORDS", "PLANNING", "ACTIVE", "RETENTION", "CLOSED"], machine: "ortho-case", requiredRecords: ["signed-exam", "ortho-records", "ceph-or-opg"], usesLabWorkOrders: true, usesImaging: true },
  ENDODONTICS: { specialty: "ENDODONTICS", charts: ["odontogram", "endo-canals"], stages: ["DIAGNOSIS", "ACCESS", "SHAPING", "OBTURATION", "RESTORATION_REFERRAL"], requiredRecords: ["signed-exam", "working-length", "periapical-image"], usesLabWorkOrders: false, usesImaging: true },
  PERIODONTICS: { specialty: "PERIODONTICS", charts: ["odontogram", "perio"], stages: ["CHARTING", "INITIAL_THERAPY", "REEVALUATION", "SURGICAL", "MAINTENANCE"], requiredRecords: ["signed-perio-chart"], usesLabWorkOrders: false, usesImaging: true },
  IMPLANTOLOGY: { specialty: "IMPLANTOLOGY", charts: ["odontogram", "implant-records"], stages: ["ASSESSMENT", "PLACEMENT", "HEALING", "UNCOVER", "RESTORATION"], machine: "implant-site", requiredRecords: ["signed-exam", "cbct-or-opg", "implant-lot", "consent"], usesLabWorkOrders: true, usesImaging: true },
  PROSTHODONTICS: { specialty: "PROSTHODONTICS", charts: ["odontogram"], stages: ["PREPARATION", "IMPRESSION", "LAB", "TRY_IN", "FIT"], requiredRecords: ["signed-exam", "shade-where-visible"], usesLabWorkOrders: true, usesImaging: true },
  PEDIATRIC: { specialty: "PEDIATRIC", charts: ["odontogram"], stages: ["EXAM", "PREVENTION", "TREAT", "RECALL"], requiredRecords: ["signed-exam", "guardian-consent", "behaviour-rating"], usesLabWorkOrders: false, usesImaging: true },
  ORAL_SURGERY: { specialty: "ORAL_SURGERY", charts: ["odontogram"], stages: ["ASSESSMENT", "CONSENT", "PROCEDURE", "POST_OP", "REVIEW"], requiredRecords: ["signed-exam", "consent", "asa-class", "anaesthesia-lot"], usesLabWorkOrders: false, usesImaging: true },
};
