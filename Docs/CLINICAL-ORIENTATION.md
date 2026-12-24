# Clinical orientation and the image viewer (staff web)

Left and right (limb, breast, kidney, any laterality) and image orientation are never mirrored in a right-to-left language. The shared package states the same rule (`kiorly-ui-components`, `docs/CLINICAL-ORIENTATION.md`).

## Contract for this web
- Imaging is read in the centre's own DICOM viewer. Kiorly Radiology launches it with `POST /v1/exams/:id/viewer-launch` and opens the returned address in a new tab with `noopener,noreferrer`. The page draws no image of the patient (the only images are brand logos), so there is no image to mirror here (founder decision of 8 Dec 2026, `Docs/CSP_EMBEDDED_VIEWER.md`: no embedded viewer).
- Laterality is a choice among words (`Left`, `Right`, `Both sides`) shown in the user's language; the stored value is the fixed code `LEFT`, `RIGHT` or `BILATERAL`, never a position on screen.
- Only direction glyphs and decoration may flip in RTL, through the reviewed list in `test/clinical-orientation.test.ts`. A new mirroring or rotating rule fails that test until it is reviewed.
- If an in-page image viewer or a body diagram is ever added: tag it `data-clinical-orientation`, make it `dir="ltr"`, and prove it in a browser test with `orientationSnapshot` and `orientationDiff` from `kiorly-ui-components/visual/lib/orientation.ts` (LTR and RTL must match).

This is a design guard, not clinical validation.
