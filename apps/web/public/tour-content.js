// Kiorly Radiology content for the shared Kiorly tour (kiorly-tour.js, KVF): one path per role. Every `target` is an element of this build and every
// `feature` a manifest flag (test/tour-content.test.ts keeps both true), so the tour describes what is deployed; steps whose feature is off are skipped.
// Texts are dictionary keys (EN and AR in app.js).
export const RADIOLOGY_TOUR = {
  order: ["owner", "admin", "reception", "technician", "radiologist", "finance"],
  roles: {
    owner: {
      label: "tourRoleOwner",
      items: [
        { id: "staff", text: "tiStaff", hint: "tiStaffHint", tab: "admin" },
        { id: "pacs", text: "tiPacs", hint: "tiPacsHint", tab: "integrations", feature: "radiology.pacs.dicomweb" },
        { id: "catalogue", text: "tiCatalogue", hint: "tiCatalogueHint", tab: "admin" },
        { id: "plan", text: "tiPlan", hint: "tiPlanHint", tab: "admin" },
        { id: "connect", text: "tiConnect", hint: "tiConnectHint", tab: "integrations" },
      ],
      steps: [
        { target: '[data-tab="overview"]', title: "tsOverview", body: "tsOverviewBody", tab: "overview" },
        { target: "#staffadd", title: "tsStaff", body: "tsStaffBody", tab: "admin" },
        { target: "#subbox", title: "tsPlan", body: "tsPlanBody", tab: "admin" },
        { target: "#ixpacsform", title: "tsPacs", body: "tsPacsBody", tab: "integrations", feature: "radiology.pacs.dicomweb" },
        { target: "#kxconnect", title: "tsConnect", body: "tsConnectBody", tab: "integrations" },
      ],
    },
    admin: {
      label: "tourRoleAdmin",
      items: [
        { id: "staff", text: "tiStaff", hint: "tiStaffHint", tab: "admin" },
        { id: "credentials", text: "tiCredentials", hint: "tiCredentialsHint", tab: "admin" },
        { id: "templates", text: "tiTemplates", hint: "tiTemplatesHint", tab: "admin" },
        { id: "machines", text: "tiMachines", hint: "tiMachinesHint", tab: "admin" },
      ],
      steps: [
        { target: "#staffadd", title: "tsStaff", body: "tsStaffBody", tab: "admin" },
        { target: "#credform", title: "tsCredentials", body: "tsCredentialsBody", tab: "admin" },
        { target: "#tplform", title: "tsTemplates", body: "tsTemplatesBody", tab: "admin" },
      ],
    },
    reception: {
      label: "tourRoleReception",
      items: [
        { id: "patient", text: "tiPatient", hint: "tiPatientHint", tab: "patients" },
        { id: "booking", text: "tiBooking", hint: "tiBookingHint", tab: "reception" },
        { id: "schedule", text: "tiSchedule", tab: "schedule" },
      ],
      steps: [
        { target: "#ptform", title: "tsPatient", body: "tsPatientBody", tab: "patients" },
        { target: "#bknew", title: "tsBooking", body: "tsBookingBody", tab: "reception" },
        { target: "#bkcal", title: "tsCalendar", body: "tsCalendarBody", tab: "reception" },
        { target: "#schedform", title: "tsSchedule", body: "tsScheduleBody", tab: "schedule" },
      ],
    },
    technician: {
      label: "tourRoleTechnician",
      items: [{ id: "worklist", text: "tiWorklist", tab: "tech" }],
      steps: [{ target: "#techrefresh", title: "tsWorklist", body: "tsWorklistBody", tab: "tech" }],
    },
    radiologist: {
      label: "tourRoleRadiologist",
      items: [
        { id: "reporting", text: "tiReporting", tab: "rad" },
        { id: "critical", text: "tiCritical", hint: "tiCriticalHint", tab: "critical" },
      ],
      steps: [
        { target: "#radrefresh", title: "tsReporting", body: "tsReportingBody", tab: "rad" },
        { target: "#critrefresh", title: "tsCritical", body: "tsCriticalBody", tab: "critical" },
      ],
    },
    finance: {
      label: "tourRoleFinance",
      items: [
        { id: "billing", text: "tiBilling", tab: "billing" },
        { id: "claims", text: "tiClaims", tab: "ops", feature: "radiology.insurance_claims" },
        { id: "kpis", text: "tiKpis", tab: "overview", feature: "radiology.analytics" },
      ],
      steps: [
        { target: "#billfilter", title: "tsBilling", body: "tsBillingBody", tab: "billing" },
        { target: "#oplclaims", title: "tsClaims", body: "tsClaimsBody", tab: "ops", feature: "radiology.insurance_claims" },
        { target: "#ankpis", title: "tsKpis", body: "tsKpisBody", tab: "overview", feature: "radiology.analytics" },
      ],
    },
  },
};
/** The default path from the signed-in person's permissions (they can switch in the checklist). */
export const radiologyRoleOf = (can) => (can("radiology.admin") ? "owner" : can("radiology.sign") || can("radiology.report") ? "radiologist" : can("radiology.acquire") ? "technician" : can("radiology.finance.view") ? "finance" : "reception");
