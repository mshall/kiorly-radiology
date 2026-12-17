---
guideId: radiology.clinician.sign-release
taskId: rad.report.sign
persona: clinician
product: radiology
locale: en
dir: ltr
riskTier: clinical
reviewStatus: SOURCE
route: /app/#rad
deepLink: /app/#rad
sourceVersion: 6d4334d
lastVerified: 2026-12-17
lastVerifiedResult: SOURCE_CHECKED_NOT_RUN_LIVE
---

# Sign a report and release it

## 1. What you will do

Sign the finished report under your name, then release it so the patient and referrer can read it.

**Who this is for:** Radiologists with a verified credential and a current licence.

**Result:** The report shows “Signed” and then “Released”. Signing is by a person only; automated signing is refused.

## 2. Where to start

- **Path:** Radiologist
- **Quick open:** This tab has its own address: the tab name after the # sign (see the deep link in the guide header). The side rail also has a find button (magnifier) at its top to search for a screen by name.
- **On a phone or tablet:** This task is designed for a desktop or laptop screen with the full tab bar. On a phone, ask a colleague at a workstation to finish it.

## 3. Before you start

- The report has findings and an impression, and it is your report or assigned to you.
- Your professional credential is verified and your licence is not expired.
- Permissions needed: `radiology.view`, `radiology.report`, `radiology.sign`, `radiology.release`
- Lab switches that must be on: `radiology.enabled`

## 4. Steps

1. Open the “Radiologist” tab in the side rail. If the rail shows only icons, hold the pointer over an icon to see its name, or expand the rail with the first button at its top.
2. Check “Report”: select the draft in the list; the progress strip shows “Draft”, “Signed” and “Released”.
3. Select “Sign (radiologists only)”. Confirm the question “Sign this report?” “Signing seals this version under your name. After signing, changes need an addendum or an amendment.”
4. Select “Release”. Confirm the question “Release this report?”

![Real screenshot, demonstration data](../../screens/en/report-release-radiologist.annotated.png)

*Real screenshot, demonstration data*
- (1) “Report”
- (2) “Release”

![Real screenshot, demonstration data](../../screens/en/report-sign-radiologist.annotated.png)

*Real screenshot, demonstration data*
- (1) “Radiologist”
- (2) “Report”
- (3) “Sign (radiologists only)”

## 5. When your screen is different

- **If your centre requires a peer review before signing** (after step 2): Select “Approve”. This is done by a second radiologist on a report sent to them in “Peer review queue”; the author cannot approve their own report. “Return to author” sends it back with a comment.
- **If your centre requires a peer review before signing:** Your centre requires an approving review by another radiologist before signing: “An approving review by another radiologist is required before signing.” Send the draft with “Send for peer review”, wait for the approval, then sign.
- **If the report is already signed:** After signing, the form is sealed. The button “Release” appears; a signed but unreleased report cannot be read by the patient yet.
- **If you do not have permission radiology.release:** If you can sign but not release, stop after signing and tell the person who releases reports.
- **If you do not have permission radiology.sign:** Only a radiologist with a verified credential can sign: “Sign (radiologists only)”. Others hand the draft over.
- **If your radiology is a department inside a hospital or clinic:** In a hospital or clinic department, signing and release only apply to your own department's reports.

## 6. How you know it worked

- After signing the strip shows “Signed”; after release it shows “Released”.

## 7. Correct, cancel or reverse

- Before you confirm the question, press “Cancel”. After signing or release the report cannot be changed or taken back: use an addendum or an amendment (see the addendum guide).

## 8. Common problems

- **What you see:** “Your professional credential is not verified.”
  - **Likely reason:** Your professional credential is not verified.
  - **Safe next step:** Ask your administrator to have a second person verify it.
- **What you see:** “Your licence has expired.”
  - **Likely reason:** Your licence has expired.
  - **Safe next step:** Do not sign. Ask your administrator to record the renewed licence.
- **What you see:** “An approving review by another radiologist is required before signing.”
  - **Likely reason:** The centre requires a peer approval first.
  - **Safe next step:** Send it for peer review and wait.
- **What you see:** “You cannot review your own report.”
  - **Likely reason:** You tried to review your own report.
  - **Safe next step:** Ask another radiologist.
- **What you see:** “The report cannot be released yet.”
  - **Likely reason:** The report is not signed or something blocks release.
  - **Safe next step:** Check the progress strip: sign first, then release.
- **What you see:** “Reports are signed only by a person.”
  - **Likely reason:** Reports are signed only by a person.
  - **Safe next step:** Sign with your own signed-in account.
- **What you see:** “You do not have permission for this.”
  - **Likely reason:** Your role does not hold the permission for this action.
  - **Safe next step:** Do not try another account. Ask your centre administrator to check your role.

## 9. Related guides

- [Write and save a report draft](../clinician/report-draft.md)
- [Add an addendum or correct a signed report](../clinician/addendum.md)
- [Share a released report with a time-limited link](../clinician/share-report.md)

### Questions

**Why can I not release my own signed report?**

Release is a separate permission. Some centres give it to a different person; ask your administrator.

**Last verified:** 6d4334d · 2026-12-17

**Feedback:** Something in this guide does not match your screen? Tell your centre administrator or the Kiorly support team, and mention the guide name and the version above.
