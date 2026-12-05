# Phase 0 — mandatory technical proof of concept
Status: NOT RUN. Do not infer CLI model names/flags from ChatGPT web labels. Verify current official documentation and installed --help/version before choosing exact invocation. Record URLs/date/version, license/terms for automated personal subscription use, limits, authentication method, noninteractive mode, output event format, permissions, model/effort capabilities. Owner performs official server login; never harvest tokens, no default API fallback or billing. If terms prohibit proposed use, stop and request decision.
Implement small executable harness under poc/ with commands doctor, mock-test, live-test (explicit opt-in), report. Test on actual Docker target (ARM64/AMD64 as relevant). Store sanitized fixtures and report under evidence/poc/ (no auth, no personal data); live tests use harmless synthetic question/files. Each gate requires evidence:
P01 both official binaries installed and pinned, versions/auth statuses confirmed.
P02 real noninteractive request each, verify model/effort and provider plan; detect unsupported/unknown; no paid fallback.
P03 real provider web search/fetch read-only public source and output provenance; no personal upload to web endpoints.
P04 isolated file reading and Python calculation 2+3=5, create artifact, capture exit and verify checksum.
P05 simultaneous separate sessions same brief; sentinel peer output inaccessible until reveal; role dirs and process contexts independent.
P06 resume native IDs after process and app restart; if impossible test explicit history reconstruction and label limitation.
P07 machine-readable stream actual messages/tool events/errors/exit; fixture for unknown event; validate output not fabricated.
P08 structured turn metadata, observer JSON, review JSON: parse/schema validation, malformed output handled with bounded retry only if authorized.
P09 security gate: unprivileged shell cannot access provider credentials, host files, peer unshared data, Docker socket, app DB; deny exfiltration to nonapproved endpoints. If native auth cannot be isolated with supported means, do not claim secure deployment; stop and propose owner-approved alternative.
P10 timeout/interrupt kills entire process tree; preserve partial result; recover from unknown submission without duplicate automatic work.
P11 auth expiry, quota and process failure classification; preserve completed peer; detect if no numeric usage; no invented quotas.
P12 observer can run separate session alongside debate or safely queue; test final reserve and caps.
P13 persistent Docker volumes, private ingress only, reboot recovery and SSE reconnect.
P14 real end-to-end synthetic two-round debate with Observer direct report and actual artifact evidence, no hidden extra calls.
Report: status PASS/FAIL/BLOCKED/NOT_RUN per gate, exact sanitized command, version, timestamps, expected/actual, artifact hashes, residual risks, verified capability matrix. Record approved alternatives explicitly; do not start dependent production implementation until owner accepts PoC and all mandatory safety gates pass. Mock work may proceed only as harness/test support, not claim product ready.
Official documentation starting points (verify current paths and content): https://developers.openai.com/codex/ ; https://code.claude.com/docs/ ; https://docs.github.com/ . These are references to consult, not verified claims in this spec.
