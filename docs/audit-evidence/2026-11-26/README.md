# Evidence for the 26 November 2026 readiness audit

These are audit artifacts, not application implementation changes.

- [Automated tests](C:/Users/MSI/Documents/saas/docs/audit-evidence/2026-11-26/automated-tests.log.txt): 93 existing tests passed.
- [Type checks](C:/Users/MSI/Documents/saas/docs/audit-evidence/2026-11-26/typecheck.log.txt) and [lint](C:/Users/MSI/Documents/saas/docs/audit-evidence/2026-11-26/lint.log.txt): passed.
- [Production build](C:/Users/MSI/Documents/saas/docs/audit-evidence/2026-11-26/production-build.log.txt): passed in an isolated source snapshot with installed dependencies reused.
- [Coverage summary](C:/Users/MSI/Documents/saas/docs/audit-evidence/2026-11-26/coverage-summary.txt): API coverage from the existing suite.
- [HTTP smoke results](C:/Users/MSI/Documents/saas/docs/audit-evidence/2026-11-26/http-smoke.json.txt): 44 frontend page responses plus 5 read-only/preflight local API checks. Frontend checks are HTML requests, not authenticated browser journeys.
- [Dependency audit](C:/Users/MSI/Documents/saas/docs/audit-evidence/2026-11-26/dependency-audit.json): registry advisory snapshot for production dependencies; no packages were upgraded.
- [Defect probe output](C:/Users/MSI/Documents/saas/docs/audit-evidence/2026-11-26/defect-probes.log.txt) and [probe source](C:/Users/MSI/Documents/saas/docs/audit-evidence/2026-11-26/readiness-audit-probes.test.ts.txt): 11 isolated reproductions. These tests assert defective current behavior; they are not passing safety requirements.

Probe execution used the file as `apps/api/src/application/services/readiness-audit-probes.test.ts` in the isolated snapshot, with:

```powershell
corepack pnpm exec vitest run src/application/services/readiness-audit-probes.test.ts
```

The working directory was the snapshot's `apps/api`. Storage/Redis/realtime/provider mutations were mocked, and the internal-URL fetch was replaced with a stub. No actual account was deleted, membership changed, private URL fetched, AI request purchased or WhatsApp message sent. Preserve that isolation when reproducing. Change the assertions to require safe behavior when implementing regression tests for fixes; do not incorporate tests that expect vulnerabilities as the release gate.

The temporary snapshot was `C:\Users\MSI\AppData\Local\Temp\novachat-readiness-4cbbff37`. Both temporary frontend smoke-test servers were stopped by the harness. Real `.env` files were excluded from the snapshot and are absent from the saved evidence.
