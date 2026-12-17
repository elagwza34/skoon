# RELEASE READINESS

## NO-GO

Focused tests support the new cashier and reporting paths. Release remains blocked by incomplete regression coverage and the dependency audit.

| Gate | State |
|---|---|
| Local build, lint, typecheck, Prisma validation, offline suite | Passed |
| Targeted local PostgreSQL mutation, concurrency and report contracts | Passed |
| Local browser report checks and manual served-order workflow | Passed with a disposable identity provider |
| XLSX reader and browser PDF reconciliation | Passed on the 27-invoice fixture |
| Financial, handover, refund, shift, inventory, cashier and service-request regression suites | Failures or incomplete coverage. See TEST_RESULTS.md. |
| Dependency security review | Blocked by 16 audit findings including one critical |
| Real authentication, deployment schema, terminal synchronization, thermal hardware and peak load | Not verified |
| Live migration, release and production data | Excluded pending separate Owner authorization |

Resolve fixture drift without weakening Owner authority or financial controls. Investigate outstanding advance closure and item-void waste policy. Verify populated migration history, role and RLS behavior, representative statement timing, QR and printer workflows in a disposable production-like environment. Repeat all release checks and obtain explicit approval before deployment.
