---
guideId: radiology.manager.billing
taskId: rad.billing.invoice
persona: manager
product: radiology
locale: en
dir: ltr
riskTier: financial
reviewStatus: SOURCE
route: /app/#billing
deepLink: /app/#billing
sourceVersion: 6d4334d
lastVerified: 2026-12-17
lastVerifiedResult: SOURCE_CHECKED_NOT_RUN_LIVE
---

# Invoice or void a captured charge

## 1. What you will do

Review captured charges of examinations and turn a charge into an invoice, or void a charge that should not be billed.

**Who this is for:** Centre managers and finance staff with the finance permission.

**Result:** An invoice number is shown and the charge moves out of the captured list, or the charge shows as voided with your reason recorded.

## 2. Where to start

- **Path:** Billing
- **Quick open:** This tab has its own address: the tab name after the # sign (see the deep link in the guide header). The side rail also has a find button (magnifier) at its top to search for a screen by name.
- **On a phone or tablet:** This task is designed for a desktop or laptop screen with the full tab bar. On a phone, ask a colleague at a workstation to finish it.

## 3. Before you start

- The exam was performed and its charge was captured. Cash receipts recorded at the front desk appear here too.
- Permissions needed: `radiology.view`, `radiology.finance.view`
- Lab switches that must be on: `radiology.enabled`

## 4. Steps

1. Open the “Billing” tab in the side rail. If the rail shows only icons, hold the pointer over an icon to see its name, or expand the rail with the first button at its top.
2. Select “Refresh”. Use the status filter at the top right of the page to see captured, invoiced or voided charges.

## 5. When your screen is different

- **If the charge is captured and not yet invoiced** (after step 2): Select “Invoice”. On the row of a captured charge.
- **If the charge is captured and not yet invoiced** (after step 2): Select “Void”. Only for a charge that should not be billed. Give the reason when asked: “Void this charge?” “The charge is cancelled and recorded with your reason. It cannot be invoiced afterwards.”
- **If you do not have permission radiology.finance.view:** Without the finance permission the list and every button here are refused with a permission message.
- **If your radiology is a department inside a hospital or clinic:** In a hospital or clinic department, charges are those of your own department; how they reach the hospital's accounts is outside this page.
- **If your radiology is a standalone centre:** A standalone centre invoices its own charges here and can see its own figures under “Financial intelligence”: “Each figure shows how it is worked out and where it comes from. A figure with a missing input is unknown, not zero.”

## 6. How you know it worked

- After “Invoice” a message shows the invoice number (“Invoice”) and the list refreshes.

## 7. Correct, cancel or reverse

- A charge is voided with “Void” and a reason, before it is invoiced. An issued invoice is not deleted from this page; ask your accountant how to correct it.

## 8. Common problems

- **What you see:** “Nothing to invoice for this booking.”
  - **Likely reason:** The booking has no captured charge.
  - **Safe next step:** Check the status filter and the booking, then refresh.
- **What you see:** “This plan has no price in your market yet. Kiorly will confirm it.”
  - **Likely reason:** The service has no active price.
  - **Safe next step:** Ask your administrator to set the price in configuration.
- **What you see:** “A different person must approve this refund first.”
  - **Likely reason:** A refund needs approval from a second person.
  - **Safe next step:** Ask another finance user to approve it in the refund requests list.
- **What you see:** “You do not have permission for this.”
  - **Likely reason:** Your role does not hold the permission for this action.
  - **Safe next step:** Do not try another account. Ask your centre administrator to check your role.

## 9. Related guides

- [Book an examination on a machine](../frontdesk/schedule-booking.md)

### Questions

**Why is a figure shown as unknown and not zero?**

“Each figure shows how it is worked out and where it comes from. A figure with a missing input is unknown, not zero.”

**Last verified:** 6d4334d · 2026-12-17

**Feedback:** Something in this guide does not match your screen? Tell your centre administrator or the Kiorly support team, and mention the guide name and the version above.
