# kiorly-radiology

Kiorly Radiology Management (Kiorly RM) and the Kiorly Vertical Framework (KVF). Local repository; not pushed (needs FD-R01). Documents: `kiorex-v2/_docs/radiology/`.

| Package | Purpose | Status |
|---|---|---|
| `packages/vertical-framework` | Manifest, registry, capability catalogue, operating-mode and marketplace resolvers, scaffold generator, conformance suite, reference SCAFFOLD vertical | Built, 14 tests |
| `packages/radiology-domain` | Radiology Engine domain core: five state machines, referral verification, screening, equipment slot rules, report signing and versions, critical findings, event contracts, PACS port plus simulator, shared-engine ports, vertical manifest | Built, 29 tests |

No database, API or UI yet (backlog R-P0-2 onward). Everything is pure TypeScript with no runtime dependencies: Node 24 type stripping, `node --test`.

```bash
npm install --offline
npm test
```

Typecheck uses a TypeScript compiler from another workspace repo (none is installed here): `<path>/tsc --noEmit -p packages/<pkg>/tsconfig.json`.

Safety statements: clinical AI is disabled; every integration is NOT_VALIDATED; the PACS adapter is a simulator; nothing here is validated against a device, a regulator or real clinical data (synthetic only).
