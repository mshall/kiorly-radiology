---
guideId: radiology.frontdesk.schedule-booking
taskId: rad.booking.create
persona: frontdesk
product: radiology
locale: en
dir: ltr
riskTier: standard
reviewStatus: SOURCE
route: /app/#reception
deepLink: /app/#reception
sourceVersion: 6d4334d
lastVerified: 2026-12-17
lastVerifiedResult: SOURCE_CHECKED_NOT_RUN_LIVE
---

# Book an examination on a machine

## 1. What you will do

Book a patient for an imaging service on a specific machine and time, then confirm the booking.

**Who this is for:** Front desk staff.

**Result:** The booking shows on the day calendar for that machine and, once confirmed, can be checked in when the patient arrives.

## 2. Where to start

- **Path:** Reception
- **Quick open:** This tab has its own address: the tab name after the # sign (see the deep link in the guide header). The side rail also has a find button (magnifier) at its top to search for a screen by name.
- **On a phone or tablet:** This task is designed for a desktop or laptop screen with the full tab bar. On a phone, ask a colleague at a workstation to finish it.

## 3. Before you start

- The patient exists. If not, register them first in the Patients tab: look up before you register, because a shared phone number is not the same person.
- For a service that needs a referral, the referral is claimed or received first (see the referral guide).
- Permissions needed: `radiology.view`, `radiology.register`
- Lab switches that must be on: `radiology.enabled`

## 4. Steps

1. Open the “Reception” tab in the side rail. If the rail shows only icons, hold the pointer over an icon to see its name, or expand the rail with the first button at its top.
2. Select “New booking”.
3. Choose the imaging service (it fixes the modality, for example ultrasound or X-ray) in “Service”.
4. Type the patient key shown for the patient after you looked them up or registered them in the Patients tab in “Patient”.
5. Choose the machine or room that matches the service in “Machine”.
6. Type the date and start time in “Start”.
7. Select “Create”.

![Real screenshot, demonstration data](../../screens/en/schedule-booking-new.annotated.png)

*Real screenshot, demonstration data*
- (1) “Service”
- (2) “Patient”
- (3) “Machine”
- (4) “Start”
- (5) “Referral ID”
- (6) “Create”

## 5. When your screen is different

- **If the referral is a digital one with a reference** (after step 6): Type the referral ID printed on the referral in “Referral ID”.
- **If ** (after step 7): Select “Confirm”. Select the new booking in the day calendar first; the buttons below it depend on its state.
- **If your radiology is a department inside a hospital or clinic:** In a department of a hospital or clinic you only see and book your own department's services and machines. If you get the department message, ask your administrator to assign you.
- **If your radiology is a standalone centre:** A standalone centre books all of its own services and machines. A patient who walks in is booked the same way.
- **If you do not have permission radiology.register:** Without the booking permission the calendar is hidden from you; this guide does not apply.
- **If no connection:** There is no offline mode: the server checks every slot. Retry when you are connected.

## 6. How you know it worked

- The window closes and the booking appears in the calendar at the chosen time on the chosen machine.
- After you confirm it, the state tag changes from the requested state to confirmed.

## 7. Correct, cancel or reverse

- To change the time or machine, select the booking and use “Move”, or drag it in the calendar. To stop it, select it and use “Cancel” and confirm the question; the slot is freed and a new booking is needed to bring the patient back.

## 8. Common problems

- **What you see:** “That time or machine is not available.”
  - **Likely reason:** Another booking or a hold already uses that machine and time.
  - **Safe next step:** Pick another time or machine in the same window.
- **What you see:** “The machine does not do this type of examination.”
  - **Likely reason:** The machine does not do the modality of the service.
  - **Safe next step:** Choose a machine of the right type.
- **What you see:** “This examination needs a referral.”
  - **Likely reason:** This service needs a referral and none was given.
  - **Safe next step:** Claim or receive the referral, then enter its ID.
- **What you see:** “You are not assigned to this department.”
  - **Likely reason:** In a hospital or clinic department you can only act on your own department's work.
  - **Safe next step:** Ask your administrator to assign you to the department, or hand the item to someone who is.
- **What you see:** “You do not have permission for this.”
  - **Likely reason:** Your role does not hold the permission for this action.
  - **Safe next step:** Do not try another account. Ask your centre administrator to check your role.

## 9. Related guides

- [Claim a patient's digital referral](../frontdesk/referral-claim.md)
- [Run an examination from the technician worklist](../technician/worklist-exam.md)
- [Invoice or void a captured charge](../manager/billing.md)

### Questions

**Can I book a patient who has not been registered?**

No. The booking needs the patient key, which exists only after registration.

**Last verified:** 6d4334d · 2026-12-17

**Feedback:** Something in this guide does not match your screen? Tell your centre administrator or the Kiorly support team, and mention the guide name and the version above.
