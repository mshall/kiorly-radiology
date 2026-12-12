/**
 * Kiorly Radiology — Connect to Kiorly (ADR-040 Mode B). Pure step model.
 * Shared kinds with Clinic/Pharmacy/Lab/Dental; no second onboarding engine.
 */
export type ConnectStatus = "STANDALONE" | "CONSENTED" | "REQUESTED" | "CHANGES_REQUESTED" | "REJECTED" | "APPROVED" | "PAUSED";
export type StepStatus = "done" | "action_needed" | "waiting_kiorex" | "blocked";
export interface ConnectStep { key: string; status: StepStatus; optional?: boolean; link?: string; detail?: Record<string, unknown> }

export interface RadiologyConnectFacts {
  status: ConnectStatus;
  branches: number;
  services: number;
  pricedServices: number;
  branchesMissingLicence: number;
  branchesMissingRadiationLicence: number;
  termsAccepted: boolean;
  payoutLabel: boolean;
  liveOnKiorly: boolean;
}

export function computeRadiologySteps(f: RadiologyConnectFacts): ConnectStep[] {
  const s: ConnectStep[] = [];
  s.push({ key: "facility", status: f.branches > 0 ? "done" : "action_needed", link: "/settings", detail: { branches: f.branches } });
  s.push({ key: "catalogue", status: f.services > 0 ? "done" : "action_needed", link: "/services", detail: { services: f.services } });
  s.push({ key: "price_list", status: f.services > 0 && f.pricedServices >= f.services ? "done" : "action_needed", link: "/services", detail: { priced: f.pricedServices, services: f.services } });
  s.push({
    key: "licence",
    status: f.branches > 0 && f.branchesMissingLicence === 0 && f.branchesMissingRadiationLicence === 0 ? "done" : "action_needed",
    link: "/settings",
    detail: { branchesMissingLicence: f.branchesMissingLicence, branchesMissingRadiationLicence: f.branchesMissingRadiationLicence },
  });
  s.push({ key: "payout", status: f.payoutLabel ? "done" : "action_needed", detail: {} });
  s.push({ key: "terms", status: f.termsAccepted ? "done" : "action_needed", detail: {} });
  const prereq = s.filter((x) => !x.optional).every((x) => x.status === "done");
  const requested: StepStatus = f.status === "APPROVED" ? "done" : ["REQUESTED", "PAUSED"].includes(f.status) ? "waiting_kiorex" : prereq ? "action_needed" : "blocked";
  s.push({ key: "request", status: f.status === "CHANGES_REQUESTED" || f.status === "REJECTED" ? (prereq ? "action_needed" : "blocked") : requested, detail: { connectStatus: f.status } });
  s.push({ key: "live", status: f.status === "APPROVED" && f.liveOnKiorly ? "done" : "blocked", detail: {} });
  return s;
}

export const progressPct = (steps: ConnectStep[]) => {
  const req = steps.filter((s) => !s.optional);
  return Math.round((req.filter((s) => s.status === "done").length / req.length) * 100);
};

export const canRequest = (steps: ConnectStep[], status: ConnectStatus) =>
  (status === "CONSENTED" || status === "CHANGES_REQUESTED" || status === "REJECTED") &&
  steps.filter((s) => !s.optional && !["request", "live"].includes(s.key)).every((s) => s.status === "done");
