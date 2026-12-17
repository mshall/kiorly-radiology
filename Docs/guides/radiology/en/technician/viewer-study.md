---
guideId: radiology.technician.viewer-study
taskId: rad.study.link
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

# Open the images and link the right study

## 1. What you will do

Open an exam's images, find the study in the archive, and deal with a held or missing study. The guide ends when the right study is linked to the exam.

**Who this is for:** Radiographers and technicians.

**Result:** The exam shows its images and moves on to quality check and reporting.

## 2. Where to start

- **Path:** Technician
- **Quick open:** This tab has its own address: the tab name after the # sign (see the deep link in the guide header). The side rail also has a find button (magnifier) at its top to search for a screen by name.
- **On a phone or tablet:** This task is designed for a desktop or laptop screen with the full tab bar. On a phone, ask a colleague at a workstation to finish it.

## 3. Before you start

- The exam is in a state where images can exist: the acquisition is complete.
- Permissions needed: `radiology.view`, `radiology.acquire`, `radiology.images.view`
- Lab switches that must be on: `radiology.enabled`

## 4. Steps

1. Open the “Technician” tab in the side rail. If the rail shows only icons, hold the pointer over an icon to see its name, or expand the rail with the first button at its top.
2. Select “Open images”. The image viewer opens in a new browser tab. It is for review and comparison only.

## 5. When your screen is different

- **If not (the images do not match the examination)** (after step 2): Select “Find study in the archive”. Use it when the exam shows no images yet.
- **If the images do not match the examination** (after step 2): Select “Check the archive again”.
- **If the images do not match the examination** (after step 2): Select “Review the held study”.
- **If the images do not match the examination** (after step 2): Select “Set aside”. Only for a study that belongs to another patient or exam. Give the reason when asked. The study stays in the archive.
- **If the centre has no linked image archive** (after step 2): Select “Upload images”. Choose the image file when the window opens. Only the accepted file types are allowed.
- **If no images arrived for the examination** (after step 2): Select “Refresh”. The second “Refresh” button belongs to the list “Studies without an order” further down the page.
- **If no images arrived for the examination:** If no images arrived: check the list “Studies without an order”. “Images in the archive today whose accession number is not an examination here. Correct the accession at the machine or in the archive, then use Find study.” If the list says “This list needs an archive connection that belongs to your centre only.”, the centre has no archive connection of its own; use the upload option or ask your administrator.
- **If the images do not match the examination:** “The images do not match this patient or accession. Check them with the archive before linking.” A patient shown as “Different patient in the archive” must never be linked. The exam stays held until a correct study arrives.
- **If your radiology is a department inside a hospital or clinic:** In a hospital or clinic department the archive may be the hospital's own; the steps and labels are the same. The viewer follows your centre's cleared diagnostic workstation for diagnosis.
- **If you do not have permission radiology.images.view:** Without the image permission the viewer button is refused with a permission message.

## 6. How you know it worked

- The viewer opens in a new tab, or the exam moves from waiting to received with the study linked.

## 7. Correct, cancel or reverse

- A wrong study is set aside with “Set aside” and a reason; it stays in the archive and in the audit trail, and is never attached to this exam.

## 8. Common problems

- **What you see:** “There is no matched study for this examination yet.”
  - **Likely reason:** No study has reached the archive for this exam yet.
  - **Safe next step:** Check that the machine sent it, then use the archive search again.
- **What you see:** “No viewer address is configured.”
  - **Likely reason:** The centre has no image viewer set up.
  - **Safe next step:** Ask your administrator. Use the workstation of your centre meanwhile.
- **What you see:** “These images belong to a different examination.”
  - **Likely reason:** The images belong to a different examination.
  - **Safe next step:** Set the study aside and correct the accession at the machine.
- **What you see:** “The archive cannot be reached.”
  - **Likely reason:** The archive could not be reached.
  - **Safe next step:** Try again in a minute. If it persists, use the upload option and tell your administrator.
- **What you see:** “You do not have permission for this.”
  - **Likely reason:** Your role does not hold the permission for this action.
  - **Safe next step:** Do not try another account. Ask your centre administrator to check your role.
- **What you see:** “This feature is switched off for your organisation.”
  - **Likely reason:** The centre has this capability switched off.
  - **Safe next step:** Ask your administrator whether it should be on. Use your normal manual routine meanwhile.

## 9. Related guides

- [Run an examination from the technician worklist](../technician/worklist-exam.md)
- [Write and save a report draft](../clinician/report-draft.md)

### Questions

**Can I diagnose from this viewer?**

“The image viewer is for review and comparison. Primary diagnosis follows your centre's cleared diagnostic workstation unless your regulator has cleared this viewer.”

**Last verified:** 6d4334d · 2026-12-17

**Feedback:** Something in this guide does not match your screen? Tell your centre administrator or the Kiorly support team, and mention the guide name and the version above.
