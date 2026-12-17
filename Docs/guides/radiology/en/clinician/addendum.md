---
guideId: radiology.clinician.addendum
taskId: rad.report.amend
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

# Add an addendum or correct a signed report

## 1. What you will do

Start a new version of a signed report as an addendum or an amendment, with a reason, and take it through signing again.

**Who this is for:** Radiologists.

**Result:** A new draft version exists; the signed original is kept unchanged.

## 2. Where to start

- **Path:** Radiologist
- **Quick open:** This tab has its own address: the tab name after the # sign (see the deep link in the guide header). The side rail also has a find button (magnifier) at its top to search for a screen by name.
- **On a phone or tablet:** This task is designed for a desktop or laptop screen with the full tab bar. On a phone, ask a colleague at a workstation to finish it.

## 3. Before you start

- The report is signed. “Only a signed report can be revised.”
- Permissions needed: `radiology.view`, `radiology.report`
- Lab switches that must be on: `radiology.enabled`

## 4. Steps

1. Open the “Radiologist” tab in the side rail. If the rail shows only icons, hold the pointer over an icon to see its name, or expand the rail with the first button at its top.
2. Check “Report”: select the signed or released report in the list.
3. Select “Amend or add addendum”.
4. Choose “Addendum” to add information, or “Amendment” to correct the report in “Type”.
5. Type why the report is being changed in “Reason”.
6. Select “Create”.

## 5. When your screen is different

- **If ** (after step 6): Type the new text of the addendum or amendment in “Findings”.
- **If ** (after step 6): Select “Save draft”. The new version is a draft. Sign and release it as in the signing guide.
- **If not (the report is already signed):** An unsigned draft is edited directly; addenda and amendments exist only for a signed report (“Only a signed report can be revised.”).
- **If the report is already released:** If the report was already released, the original version stays as it was seen; the patient sees the corrected version only after you release it.
- **If you do not have permission radiology.report:** Without the reporting permission “Amend or add addendum” is refused.

## 6. How you know it worked

- The window closes, a confirmation appears and the report opens as a new draft.

## 7. Correct, cancel or reverse

- Before “Create”, press “Cancel”. After the new version is signed, further changes need another addendum; nothing is overwritten.

## 8. Common problems

- **What you see:** “Only a signed report can be revised.”
  - **Likely reason:** Only a signed report can be revised.
  - **Safe next step:** Edit the draft directly instead.
- **What you see:** “A reason is required.”
  - **Likely reason:** The reason box is empty.
  - **Safe next step:** Write the reason, then create.
- **What you see:** “A signed report cannot be edited. Create an amendment or addendum.”
  - **Likely reason:** A signed version cannot be edited in place.
  - **Safe next step:** Use the addendum or amendment button.
- **What you see:** “You do not have permission for this.”
  - **Likely reason:** Your role does not hold the permission for this action.
  - **Safe next step:** Do not try another account. Ask your centre administrator to check your role.

## 9. Related guides

- [Sign a report and release it](../clinician/sign-release.md)

### Questions

**What is the difference between the two types?**

An addendum adds new information; an amendment corrects what was wrong. Both keep the original.

**Last verified:** 6d4334d · 2026-12-17

**Feedback:** Something in this guide does not match your screen? Tell your centre administrator or the Kiorly support team, and mention the guide name and the version above.
