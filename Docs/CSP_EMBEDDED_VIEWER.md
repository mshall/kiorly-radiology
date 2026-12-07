# CSP — embedded viewer pane (R08)

**Founder decision (7 Dec 2026):** allow embedding the configured OHIF/PACS viewer in the Radiology report editor.

## Policy

| Surface | CSP rule |
|---|---|
| Sealed / shared documents | Keep `frame-ancestors 'none'` (never iframe PHI docs) |
| Staff RIS web (report editor) | `frame-src 'self' <VIEWER_ORIGIN_ALLOWLIST>` |
| Viewer host (OHIF / Orthanc) | `frame-ancestors` = Radiology staff origins only (env allowlist) |

Allowlist sources (in order): centre PACS `viewer.urlTemplate` origin, then `RM_VIEWER_FRAME_SRC` / `RM_VIEWER_FRAME_ANCESTORS` env lists. Empty allowlist → open in new tab only (previous behaviour).

## Diagnostic disclaimer

Unchanged: embedded viewer is for review/comparison unless the centre’s regulator has cleared it as a primary diagnostic workstation.

## Status

Policy **recorded**. Embed pane implementation follows in Radiology web (`ris-ui` report editor) behind the allowlist; no live CSP weaken without an origin list.
