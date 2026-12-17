---
guideId: radiology.clinician.share-report
taskId: rad.report.share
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

# Share a released report with a time-limited link

## 1. What you will do

Create a secure link to the sealed report for the patient, the referrer or another party, with a recorded consent basis and an expiry.

**Who this is for:** Staff with the release permission.

**Result:** A link exists under “Existing links” with its audience, expiry and number of opens, and can be withdrawn at any time.

## 2. Where to start

- **Path:** Radiologist
- **Quick open:** This tab has its own address: the tab name after the # sign (see the deep link in the guide header). The side rail also has a find button (magnifier) at its top to search for a screen by name.
- **On a phone or tablet:** This task is designed for a desktop or laptop screen with the full tab bar. On a phone, ask a colleague at a workstation to finish it.

## 3. Before you start

- “Sharing needs a recorded consent. The link opens the sealed report only, expires, and can be withdrawn at any time.”
- Permissions needed: `radiology.view`, `radiology.release`
- Lab switches that must be on: `radiology.enabled`

## 4. Steps

1. Open the “Radiologist” tab in the side rail. If the rail shows only icons, hold the pointer over an icon to see its name, or expand the rail with the first button at its top.
2. Check “Report”: select the released report in the list.
3. Select “Share”.
4. Choose “The patient”, “The referring clinician” or “Another party” in “Who”.
5. Choose “The patient asked”, “Referring clinician of record” or “Legal requirement” in “Consent basis”.
6. Type the name of the person who agreed to the sharing in “Who gave consent”.
7. Type how long the link works, from 1 to 168 hours in “Link valid for (hours, 1 to 168)”.
8. Select “Create link”. Copy the link now: “Copy this link now. It is shown only once.”

## 5. When your screen is different

- **If a link must be withdrawn** (after step 8): Select “Withdraw”. Find the link under “Existing links” and confirm the question.
- **If the report is already released:** Only a released report can be shared; the link opens the sealed report only.
- **If you do not have permission radiology.release:** Without the release permission “Share” is refused.
- **If your radiology is a department inside a hospital or clinic:** In a hospital or clinic department, sharing with the referring clinician of record is the usual case; the patient can also read released reports in their own app.

## 6. How you know it worked

- The link appears once in the window. Send it to the person yourself; the app does not send it for you.

## 7. Correct, cancel or reverse

- Withdraw a link with “Withdraw” and confirm the question; it stops working at once and the row is marked “withdrawn”.

## 8. Common problems

- **What you see:** “Tick the consent box to continue.”
  - **Likely reason:** The consent basis or the person who consented is missing.
  - **Safe next step:** Fill both before creating the link.
- **What you see:** “Only released reports can be sent.”
  - **Likely reason:** The report is not released.
  - **Safe next step:** Release it first.
- **What you see:** “Choose 1 to 168 hours.”
  - **Likely reason:** The validity is outside 1 to 168 hours.
  - **Safe next step:** Enter a number from 1 to 168.
- **What you see:** “You do not have permission for this.”
  - **Likely reason:** Your role does not hold the permission for this action.
  - **Safe next step:** Do not try another account. Ask your centre administrator to check your role.

## 9. Related guides

- [Sign a report and release it](../clinician/sign-release.md)

### Questions

**Can the person open images from this link?**

“Sharing needs a recorded consent. The link opens the sealed report only, expires, and can be withdrawn at any time.”

**Last verified:** 6d4334d · 2026-12-17

**Feedback:** Something in this guide does not match your screen? Tell your centre administrator or the Kiorly support team, and mention the guide name and the version above.
