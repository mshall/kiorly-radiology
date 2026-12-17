---
guideId: radiology.clinician.critical-result
taskId: rad.critical.raise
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

# Raise a critical result so that someone must acknowledge it

## 1. What you will do

Record a critical finding with a responsible clinician, an escalation and a phone or SMS fallback.

**Who this is for:** Radiologists and reporting clinicians. This guide records the notification only; it does not replace a phone call where your centre's procedure requires one.

**Result:** The finding appears in “Critical results” as “Waiting for acknowledgement”.

## 2. Where to start

- **Path:** Radiologist
- **Quick open:** This tab has its own address: the tab name after the # sign (see the deep link in the guide header). The side rail also has a find button (magnifier) at its top to search for a screen by name.
- **On a phone or tablet:** This task is designed for a desktop or laptop screen with the full tab bar. On a phone, ask a colleague at a workstation to finish it.

## 3. Before you start

- You know the user IDs of the people to notify.
- Permissions needed: `radiology.view`, `radiology.report`
- Lab switches that must be on: `radiology.enabled`

## 4. Steps

1. Open the “Radiologist” tab in the side rail. If the rail shows only icons, hold the pointer over an icon to see its name, or expand the rail with the first button at its top.
2. Check “Report”: open the report that has the critical finding.
3. Select “Critical result”.
4. Type what was found, in plain words in “What was found”.
5. Type the user ID of the responsible clinician in “Responsible clinician (user ID)”.
6. Type the user ID of the person to escalate to in “Escalate to (user ID)”.
7. Type the number of minutes allowed before escalation in “Acknowledge within (minutes)”.
8. Tick “Phone call”. Tick at least one phone or SMS channel (“SMS”); this fallback is required.
9. Select “Send”.

## 5. When your screen is different

- **If the finding is critical:** A critical result stays in the “Critical results” tab until someone acknowledges it. Unacknowledged results escalate by themselves; past the last step the tab shows “Phone now” and a person must phone.
- **If you do not have permission radiology.report:** Without the reporting permission “Critical result” is refused. Anyone who can view radiology can read the list and use “Acknowledge”.

## 6. How you know it worked

- A confirmation appears, and in “Critical results” the item shows “Waiting for acknowledgement” until it is acknowledged (“Acknowledged”).

## 7. Correct, cancel or reverse

- A raised critical result cannot be withdrawn from here; it stays until someone acknowledges it. Before “Send”, press “Cancel”.

## 8. Common problems

- **What you see:** “Add SMS or a phone call: an app notification alone is not enough.”
  - **Likely reason:** No phone or SMS channel was ticked.
  - **Safe next step:** Tick one, then send.
- **What you see:** “Name the responsible clinician.”
  - **Likely reason:** The responsible clinician is empty.
  - **Safe next step:** Enter their user ID.
- **What you see:** “An escalation step is required.”
  - **Likely reason:** An escalation step is required.
  - **Safe next step:** Enter who to escalate to.
- **What you see:** “You do not have permission for this.”
  - **Likely reason:** Your role does not hold the permission for this action.
  - **Safe next step:** Do not try another account. Ask your centre administrator to check your role.

## 9. Related guides

- [Write and save a report draft](../clinician/report-draft.md)

### Questions

**Who can acknowledge?**

“Only the responsible clinician or an escalation recipient can acknowledge.” means only the named people can; others see the message.

**Last verified:** 6d4334d · 2026-12-17

**Feedback:** Something in this guide does not match your screen? Tell your centre administrator or the Kiorly support team, and mention the guide name and the version above.
