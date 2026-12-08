# CSP — radiology viewer framing (R08)

**Founder decision (8 Dec 2026, supersedes 7 Dec allowlist):** **Disallow** embedding the OHIF/PACS viewer in an iframe inside the Radiology staff web. Open the viewer in a **new browser tab** or the centre’s external viewer app only.

| Surface | Policy |
|---|---|
| Sealed / shared documents | Keep `frame-ancestors 'none'` (never iframe PHI docs) |
| Staff RIS web (report editor) | **No** viewer `iframe`. “Open viewer” uses `window.open` / external URL only |
| CSP | Do **not** add third-party viewer origins to `frame-src` for the RIS app |

`RM_VIEWER_FRAME_SRC` / allowlist embed pane are **not** used. Empty / unused env is fine.

Unchanged: primary diagnostic use of any viewer remains a centre/regulator matter; Kiorly only launches the configured HTTPS viewer URL with study UID (no patient identifiers in the URL).
