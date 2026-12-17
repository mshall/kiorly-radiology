# Requests from the Radiology visual guides (KFB-LAB-RAD)

Product code was not changed. These items block or weaken a guide and need an owner decision. Status labels follow the evidence rules: BUILT, FIXTURE_TESTED, UNVERIFIED.

| # | Request | Why it matters to a guide | Evidence |
|---|---------|---------------------------|----------|
| 1 | The side rail is collapsed to icons by default; tab names appear only as hover titles. | Every guide opens a tab by name. The "open a tab" step explains the rail, but a first-time user sees no text. A default-expanded rail or visible names would remove a step. | FIXTURE_TESTED. Captured with the rail expanded (stored preference); default is collapsed. |
| 2 | The static page text and the shipped catalogue disagree for several tab names (the HTML says Bookings and Reporting, the running page says Reception and Radiologist). The page heading inside a tab differs again (for example Technician tab, Worklist heading). | Guides quote the running catalogue text, which is what users see after load. Users may meet three names for one place. | FIXTURE_TESTED (screenshots). |
| 3 | There is no web screen to receive a paper referral or to work the inbound referral inbox of a hospital or clinic department. Both exist only as API routes and in the staff mobile app module list. | The referral guide covers claiming a digital referral only, and states the gap for paper and the inbox. | BUILT. Routes `/v1/referrals/paper`, `/v1/referral-intake`; no web control. |
| 4 | The claim form uses the word Claim both as a heading and as the button. | Guides must say "the button under the form". A distinct button label would be clearer in every language. | BUILT. |
| 5 | Release is hidden until a report is signed, so a draft screenshot cannot show it. | Sign and release have separate screenshots. | FIXTURE_TESTED. |
| 6 | Screening is recorded by a person with the screening permission, but the Safety screening button is shown to the technician regardless. | The technician guide gives the screening step only to holders of the permission and a handoff to everyone else. Hiding the button for others would remove a dead end. | BUILT. API route `/v1/exams/:id/screen` needs `radiology.screen`; the technician grant lacks it. |
| 7 | The extractor resolves a permission for 193 of 332 API routes. The rest are public, partner, patient or inline handlers. | The permission column in the matrix is empty for those rows; it is not a claim that they are open. | BUILT. |
| 8 | Capture used the development sign-in of the simulated mode on a private local stack. Production signs in with Kiorly Passport. | Screenshots show the same screens but were not taken through the production sign-in. | FIXTURE_TESTED. |

Planned, launch-locked or plan-gated items are kept in a private register that is not committed (`Docs/guides/radiology/private/`, git-ignored).
