# Proposed execution sequence
Claude Code owns detailed task decomposition and acceptance evidence. The following dependency order prevents UI-first work.
| Package | Scope | Gate |
|---|---|---|
| P0-A | repo scaffold for PoC, doctor and official docs/terms matrix | P01–P02 |
| P0-B | isolated runner, credentials, permissions, web/Python/files | P03–P05, P09 |
| P0-C | stream, resume, schemas, cancellation, quota and concurrency | P06–P08, P10–P12 |
| P0-D | actual deployment and real synthetic E2E | P13–P14, owner gate |
| W1 | migrations, state, event journal, authenticated API, SSE | T-STATE, T-REPLAY, T-ISOLATION |
| W2 | setup, verified settings, studio and brief/config | F-001–006, 017, 070–073 |
| W3 | runner adapters, initial/reveal, alternation, control and queue | F-007–016, 032, 038, 041–042 |
| W4 | basic Observer, notebook versions, provenance, report, MD/JSON | F-018–020, 027, 030–031, 045–046, 051–052, 055 |
| W5 | workspace, rich rendering, mobile, library and deployment | F-058, 074–076, 079–084; V0.1 gate |
| W6 | remaining V0.2 items in canonical matrix | T-SCHEMA, T-PROVENANCE, T-QUEUE |
| W7 | V0.3 reviews/report versions/all exports | T-EXPORT, T-PROVENANCE |
| W8 | V0.4 full archive/branch/backup | T-LIBRARY |
| W9 | V1.0 full regression/real E2E/owner release | 84/84 PASS |
Canonical release assignment in requirements.json; cross-cutting test obligations apply even when not listed above. W3 includes Python/web/tool proof from PoC; no duplicate agent engine. W4 and W5 include basic implementations for later-expanded functions. If owner wants complete reviewed synthesis already in V0.1, move W7 review subset forward explicitly; never claim interim direct report meets default reviewed final product.
