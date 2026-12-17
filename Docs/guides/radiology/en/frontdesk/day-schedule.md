---
guideId: radiology.frontdesk.day-schedule
taskId: rad.schedule.view
persona: frontdesk
product: radiology
locale: en
dir: ltr
riskTier: standard
reviewStatus: SOURCE
route: /app/#schedule
deepLink: /app/#schedule
sourceVersion: 6d4334d
lastVerified: 2026-12-17
lastVerifiedResult: SOURCE_CHECKED_NOT_RUN_LIVE
---

# See a day's schedule by machine

## 1. What you will do

Look at one day's bookings per machine or room before you promise a time to a patient.

**Who this is for:** Front desk staff and anyone who can view radiology.

**Result:** The day's schedule appears under the form.

## 2. Where to start

- **Path:** Schedule
- **Quick open:** This tab has its own address: the tab name after the # sign (see the deep link in the guide header). The side rail also has a find button (magnifier) at its top to search for a screen by name.
- **On a phone or tablet:** This task is designed for a desktop or laptop screen with the full tab bar. On a phone, ask a colleague at a workstation to finish it.

## 3. Before you start

- Your centre has machines and services set up in configuration.
- Permissions needed: `radiology.view`
- Lab switches that must be on: `radiology.enabled`

## 4. Steps

1. Open the “Schedule” tab in the side rail. If the rail shows only icons, hold the pointer over an icon to see its name, or expand the rail with the first button at its top.
2. Type the day you want to see in “Date”.
3. Select “Show day”.

## 5. When your screen is different

- **If your radiology is a department inside a hospital or clinic:** In a hospital or clinic department the day shows your own department's machines only.
- **If your radiology is a standalone centre:** A standalone centre sees all of its machines and rooms, one row per machine.

## 6. How you know it worked

- The status line says how many bookings the day has, and the list shows them.

## 7. Correct, cancel or reverse

- This page only reads. To change a booking, use the Bookings tab.

## 8. Common problems

- **What you see:** “Enter a valid date.”
  - **Likely reason:** The date is empty or not valid.
  - **Safe next step:** Pick a date from the date picker.
- **What you see:** “Enter a valid access token first.”
  - **Likely reason:** The session ended or the access token is missing.
  - **Safe next step:** Sign in again, then check whether your last action was saved before repeating it.
- **What you see:** “You do not have permission for this.”
  - **Likely reason:** Your role does not hold the permission for this action.
  - **Safe next step:** Do not try another account. Ask your centre administrator to check your role.

## 9. Related guides

- [Book an examination on a machine](../frontdesk/schedule-booking.md)

### Questions

**What is the difference from the Bookings tab?**

The Bookings tab is where you create and change bookings. This tab only shows the day.

**Last verified:** 6d4334d · 2026-12-17

**Feedback:** Something in this guide does not match your screen? Tell your centre administrator or the Kiorly support team, and mention the guide name and the version above.
