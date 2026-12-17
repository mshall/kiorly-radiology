---
guideId: radiology.technician.worklist-exam
taskId: rad.exam.perform
persona: technician
product: radiology
locale: en
dir: ltr
riskTier: clinical
reviewStatus: SOURCE
route: /app/#tech
deepLink: /app/#tech
sourceVersion: 6d4334d
lastVerified: 2026-12-17
lastVerifiedResult: SOURCE_CHECKED_NOT_RUN_LIVE
---

# Run an examination from the technician worklist

## 1. What you will do

Take an exam from identity check to a passed quality check, then hand it over to the radiologist. The guide ends when the exam shows as ready to report.

**Who this is for:** Radiographers and technicians.

**Result:** The exam is in the radiologist's reporting worklist with the tag “Ready to report”.

## 2. Where to start

- **Path:** Technician
- **Quick open:** This tab has its own address: the tab name after the # sign (see the deep link in the guide header). The side rail also has a find button (magnifier) at its top to search for a screen by name.
- **On a phone or tablet:** This task is designed for a desktop or laptop screen with the full tab bar. On a phone, ask a colleague at a workstation to finish it.

## 3. Before you start

- The patient was checked in and the exam was opened by the front desk. If the list says “Nothing is waiting for the technician.”, nothing is waiting.
- Permissions needed: `radiology.view`, `radiology.acquire`
- Lab switches that must be on: `radiology.enabled`

## 4. Steps

1. Open the “Technician” tab in the side rail. If the rail shows only icons, hold the pointer over an icon to see its name, or expand the rail with the first button at its top.
2. Select “Place on booked machine”.
3. Select “Start examination”.
4. Select “Acquisition complete”.
5. Select “Quality check passed”.

![Real screenshot, demonstration data](../../screens/en/worklist-exam-tech.annotated.png)

*Real screenshot, demonstration data*
- (1) “Technician”
- (2) “Worklist”

## 5. When your screen is different

- **If you have permission radiology.register** (after step 1): Select “ID checked”. Only after you have looked at the patient's ID at the machine.
- **If you have permission radiology.screen** (after step 1): Select “Safety screening”.
- **If you do not have permission radiology.screen:** The safety screening decision is not yours: when an exam shows “Safety screening”, hand it to a radiologist or screening clinician and continue only after the exam shows as screened. If the screening is on hold, do not start.
- **If the acquisition was incomplete:** If the acquisition was incomplete, use “Mark incomplete” instead of “Acquisition complete”; the exam then shows “Order a repeat”, which asks for a reason before the exam is repeated.
- **If the images do not match the examination:** If the images do not match, the exam stops with “The images do not match this patient or accession. Check them with the archive before linking.” Use the study guide to resolve it.
- **If your radiology is a department inside a hospital or clinic:** In a hospital or clinic department the list shows only your department's exams.
- **If you do not have permission radiology.acquire:** Without the acquisition permission the buttons are refused with a permission message.

## 6. How you know it worked

- After each action the exam row shows a new state tag and the next button.

## 7. Correct, cancel or reverse

- A failed quality check is recorded with “Quality check failed” after a confirmation. An incomplete exam is repeated with “Order a repeat” and a reason. Nothing is deleted.

## 8. Common problems

- **What you see:** “The examination cannot start yet: check identity, screening, referral and machine.”
  - **Likely reason:** Identity, screening, referral or machine is not ready.
  - **Safe next step:** Look at the exam's state tag and complete the missing step first.
- **What you see:** “This is the wrong machine for the booking.”
  - **Likely reason:** The exam is booked on a different machine.
  - **Safe next step:** Ask the front desk to move the booking, or use the booked machine.
- **What you see:** “Contrast is stopped for this patient. Only a radiologist can clear it.”
  - **Likely reason:** Contrast is stopped for this patient.
  - **Safe next step:** Only a radiologist can clear it. Do not continue until they have.
- **What you see:** “Quality control must pass first.”
  - **Likely reason:** The quality check has not passed.
  - **Safe next step:** Record the quality check first.
- **What you see:** “You are not assigned to this department.”
  - **Likely reason:** In a hospital or clinic department you can only act on your own department's work.
  - **Safe next step:** Ask your administrator to assign you to the department, or hand the item to someone who is.
- **What you see:** “You do not have permission for this.”
  - **Likely reason:** Your role does not hold the permission for this action.
  - **Safe next step:** Do not try another account. Ask your centre administrator to check your role.

## 9. Related guides

- [Open the images and link the right study](../technician/viewer-study.md)
- [radiology.clinician.report-sign](../technician/radiology.clinician.report-sign.md)

### Questions

**Why do I not see the screening button work for me?**

Safety screening is recorded by a person with the screening permission, usually the radiologist. Wait until the exam is screened.

**Last verified:** 6d4334d · 2026-12-17

**Feedback:** Something in this guide does not match your screen? Tell your centre administrator or the Kiorly support team, and mention the guide name and the version above.
