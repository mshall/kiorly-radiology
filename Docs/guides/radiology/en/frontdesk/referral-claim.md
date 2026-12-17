---
guideId: radiology.frontdesk.referral-claim
taskId: rad.referral.claim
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

# Claim a patient's digital referral

## 1. What you will do

Link a digital imaging referral to your centre using its reference and the patient's proof, so it can be used in a booking.

**Who this is for:** Front desk staff.

**Result:** The referral is claimed and its ID can be entered in a new booking.

## 2. Where to start

- **Path:** Reception
- **Quick open:** This tab has its own address: the tab name after the # sign (see the deep link in the guide header). The side rail also has a find button (magnifier) at its top to search for a screen by name.
- **On a phone or tablet:** This task is designed for a desktop or laptop screen with the full tab bar. On a phone, ask a colleague at a workstation to finish it.

## 3. Before you start

- The patient is present or has given you the reference and proof.
- Permissions needed: `radiology.view`, `radiology.register`
- Lab switches that must be on: `radiology.enabled`

## 4. Steps

1. Open the “Reception” tab in the side rail. If the rail shows only icons, hold the pointer over an icon to see its name, or expand the rail with the first button at its top.
2. Type the reference printed on the patient's digital referral in “Reference”.
3. Type the proof the patient gives you, for example the code they received with the referral in “Patient proof”.
4. Select “Claim”. This is the button under the form, not the heading above it.

![Real screenshot, demonstration data](../../screens/en/referral-claim-reception.annotated.png)

*Real screenshot, demonstration data*
- (1) “Reception”
- (2) “Reference”
- (3) “Patient proof”
- (4) “Claim”

## 5. When your screen is different

- **If the referral came on paper:** A paper referral cannot be claimed here. Receive it as a paper referral and have the referring clinician's details confirmed; this web page has no screen for that yet, so hand it to your administrator.
- **If your radiology is a department inside a hospital or clinic:** When your radiology is a department of a hospital or clinic, referrals can also be announced by the clinic system and wait in an inbound inbox. That inbox is not on this web page; use the staff mobile app or ask your administrator.
- **If your radiology is a standalone centre:** A standalone centre receives referrals from outside clinicians as digital references or on paper. Both lead to the same booking step.
- **If you do not have permission radiology.register:** Without the registration permission the claim is refused with a permission message.

## 6. How you know it worked

- A confirmation appears and the result area shows the claimed referral.

## 7. Correct, cancel or reverse

- A claim cannot be undone from this page. If you claimed the wrong referral, tell your administrator; do not try to claim it again.

## 8. Common problems

- **What you see:** “This referral is already claimed.”
  - **Likely reason:** The referral was already claimed.
  - **Safe next step:** Ask the patient whether another centre has it; do not repeat the claim.
- **What you see:** “Ask the patient for proof of identity.”
  - **Likely reason:** The patient proof is missing or wrong.
  - **Safe next step:** Ask the patient for the code again and type it carefully.
- **What you see:** “A valid referral is required for this examination.”
  - **Likely reason:** The referral is expired, cancelled or not valid for this centre.
  - **Safe next step:** Ask the referring clinician for a new referral.
- **What you see:** “You do not have permission for this.”
  - **Likely reason:** Your role does not hold the permission for this action.
  - **Safe next step:** Do not try another account. Ask your centre administrator to check your role.
- **What you see:** “Enter a valid access token first.”
  - **Likely reason:** The session ended or the access token is missing.
  - **Safe next step:** Sign in again, then check whether your last action was saved before repeating it.

## 9. Related guides

- [Book an examination on a machine](../frontdesk/schedule-booking.md)

### Questions

**Do I always need a referral?**

Only for services that require one. The booking tells you with a message if a referral is needed.

**Last verified:** 6d4334d · 2026-12-17

**Feedback:** Something in this guide does not match your screen? Tell your centre administrator or the Kiorly support team, and mention the guide name and the version above.
