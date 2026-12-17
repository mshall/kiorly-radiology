---
guideId: radiology.clinician.report-draft
taskId: rad.report.draft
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

# Write and save a report draft

## 1. What you will do

Start the report for an exam, write technique, findings and impression, and save the draft.

**Who this is for:** Radiologists and reporting clinicians.

**Result:** The report shows the step “Draft” and the draft is saved; it is ready to sign (see the next guide).

## 2. Where to start

- **Path:** Radiologist
- **Quick open:** This tab has its own address: the tab name after the # sign (see the deep link in the guide header). The side rail also has a find button (magnifier) at its top to search for a screen by name.
- **On a phone or tablet:** This task is designed for a desktop or laptop screen with the full tab bar. On a phone, ask a colleague at a workstation to finish it.

## 3. Before you start

- The images are linked to the exam (see the study guide) and the quality check passed.
- Permissions needed: `radiology.view`, `radiology.report`
- Lab switches that must be on: `radiology.enabled`

## 4. Steps

1. Open the “Radiologist” tab in the side rail. If the rail shows only icons, hold the pointer over an icon to see its name, or expand the rail with the first button at its top.
2. Select “Start report”. Use it on an exam tagged “Ready to report”. To continue an existing draft, select the draft in the list instead.
3. Select “Open images”. Review the images in the viewer, then come back to the report.
4. Choose a layout, or “Blank”. A layout only adds empty headings; you write the findings in “Report layout”.
5. Type how the examination was done in “Technique”.
6. Type what you see on the images in “Findings”.
7. Type your conclusion in “Impression”.
8. Select “Save draft”.

## 5. When your screen is different

- **If your centre requires a peer review before signing** (after step 8): Select “Send for peer review”.
- **If the draft was assisted by an AI tool:** If an AI tool helped with the draft, the page asks you to confirm that you reviewed the AI-assisted content before you can go on. Primary diagnosis is always your own reading.
- **If the report is already signed:** A signed report cannot be edited here; the form is read-only. Use the addendum guide.
- **If your radiology is a department inside a hospital or clinic:** In a hospital or clinic department you only see reports of exams in your own department.
- **If you do not have permission radiology.report:** Without the reporting permission the list stays empty and the form is refused.

## 6. How you know it worked

- A confirmation appears and the progress strip stays at “Draft”. Reopening the report shows what you saved.

## 7. Correct, cancel or reverse

- A draft can be saved again and again; the latest save is kept. A draft is not deleted from here.

## 8. Common problems

- **What you see:** “Findings and impression are required.”
  - **Likely reason:** Findings or impression is empty.
  - **Safe next step:** Write both, then save.
- **What you see:** “Confirm that you reviewed the AI-assisted content first.”
  - **Likely reason:** The draft was AI-assisted and you have not confirmed your review.
  - **Safe next step:** Review the content, then confirm.
- **What you see:** “Only the assigned radiologist can do this.”
  - **Likely reason:** The report is assigned to another radiologist.
  - **Safe next step:** Ask your administrator to reassign it.
- **What you see:** “Someone else changed this. Refresh and try again.”
  - **Likely reason:** Someone saved the report after you opened it.
  - **Safe next step:** Reopen the report, check the latest text, then repeat your change.
- **What you see:** “You are not assigned to this department.”
  - **Likely reason:** In a hospital or clinic department you can only act on your own department's work.
  - **Safe next step:** Ask your administrator to assign you to the department, or hand the item to someone who is.
- **What you see:** “You do not have permission for this.”
  - **Likely reason:** Your role does not hold the permission for this action.
  - **Safe next step:** Do not try another account. Ask your centre administrator to check your role.

## 9. Related guides

- [Open the images and link the right study](../technician/viewer-study.md)
- [Sign a report and release it](../clinician/sign-release.md)

### Questions

**Can the layout write my findings?**

“A layout only adds empty section headings. The findings are always written by the radiologist.”

**Last verified:** 6d4334d · 2026-12-17

**Feedback:** Something in this guide does not match your screen? Tell your centre administrator or the Kiorly support team, and mention the guide name and the version above.
