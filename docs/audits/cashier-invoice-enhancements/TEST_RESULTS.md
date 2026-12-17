# TEST RESULTS

## Local validation ? 17 December 2026

Windows, Node 24.19.0, npm 11.17.0, PostgreSQL 17.11 on loopback, Next production build served locally. The application database used a fresh Prisma schema, synthetic roles and disposable orders. No remote staging or production service was used. Tests with hardcoded hosted-project guards were run only in scratch copies with explicit loopback guards. Official staging wrappers were not invoked.

| Check | Observed result |
|---|---|
| npm run typecheck | Passed, including final test sources |
| npm run lint | Passed with zero warnings. Changed PostgreSQL test also checked independently. |
| npm test | 463 passed, 0 failed, 0 skipped. Updated two served cancellation graph expectations. |
| node --require ./tests/node-userinfo-workaround.cjs --import tsx --test tests/cashier-invoice-postgres.test.ts | 11 passed including parent, 0 failures or skips. Guard requires 127.0.0.1, database sokoon_invoice_test and SOKOON_INVOICE_FIXTURES=fresh-local-only. Fixtures remain in the stopped disposable cluster. |
| npm run test:table-workspace-postgres | 7 passed |
| tests/financial-remediation-postgres.test.ts | 10 passed on fresh skoon_financial_test with existing 20261116160000_unique_completed_electronic_reference index. Schema-only run missed the partial index. Applying it after the duplicate fixture failed. A separate fresh local cluster with the index installed before fixtures passed. No duplicate data rewritten. |
| npx prisma validate | Valid schema |
| npx prisma migrate diff | Local schema against datamodel returned no difference. This does not test Supabase policies, partial indexes or full migration replay. |
| npm run build | Passed twice with loopback settings. Final build generated all 19 static pages. Next warned that its ESLint plugin was not detected. Standalone lint passed. |
| node tests/invoice-browser.cjs | Passed on the final build for waiter, cashier and Owner. Chrome via Playwright, local fixture provider, disposable browser state, real role and branch lookups. See REPORT_EXPORT_VERIFICATION.md. |
| npm audit | Failed. 16 findings, 1 critical, 6 high and 9 moderate. cross-spawn was critical. Findings include Next, Prisma and lint dependencies. fflate was not flagged. No automatic dependency upgrades. |
| git diff --check | Passed. Working tree reviewed. No schema changes, checks of live data, commit, push or deployment. |

## Coverage

The new contracts exercised pending, new, dispatched, preparing, ready and served orders. They verify role and shift restrictions, duplicate requests, stale waiter authority and cancellation versions, unchanged order lines and amounts, notification, history, active reservations, prepared waste cost, unstarted releases, retained service, payment races, partial and pending evidence, full and partial refunds, branch scope, inactive accounts, historical cross-cashier reads, date presets, Cairo 23/25-hour days, pagination, exact totals, RTL output, inert formula text, and explicit rejection of 2,001-invoice exports. The cash collection race ran against a second cashier. The offline suite also exercises existing financial, inventory, authorization and receipt policies.

Playwright CLI verified a real served-order reassignment and cancellation on the first local build. Confirmation stayed disabled without a reason. After reassignment the order stayed served. After cancellation PostgreSQL still contained the 10 EGP discount and 90 EGP final amount. Automated browser checks also tested mobile width, filtered refund details, second-page totals, Owner charts, direct denied endpoints and A4 DOM. A local fixture service supplied synthetic Auth responses. No real Supabase login, hardware printer or production credentials were used. Reproduction requires Playwright on NODE_PATH, the local fixture service and SOKOON_BROWSER_FIXTURES pointing to disposable owner, cashier and waiter state files. Never reuse production browser state.

## Existing regression failures and gaps

These are release blockers until triaged. The failing suites are not counted as passes. Scratch diagnostics did not change repository tests or application policy.

* npm run test:cash-handover-postgres passed 10 checks and failed the advance scenario and its parent. tests/cash-handover-postgres.test.ts:133 asks a manager to establish the Owner-only float. A scratch Owner fixture got further but the expected advance-related close rejection did not occur. Verify the current handover rule separately.
* npm run test:cash-refund-postgres passed 8 and failed the history equality check and parent. tests/cash-refund-postgres.test.ts:131 compares unordered audit rows. A temporary copy ordered both snapshots by ID and passed all 10. No history was changed to pass a check.
* Direct isolated tests/cashier-postgres.test.ts:67 attempts a second active order at the occupied table. tests/financial-postgres.test.ts:110 requests the Owner-only baseline as manager. Both stopped before full coverage.
* Local copies of the hosted suites ran against PostgreSQL with a loopback-only target check. HR passed one. Service requests failed on a manager without an open shift. A temporary shift fixture then reached an Owner mutation rejected by the read-only policy.
* Inventory cleanup hit the responsibility history foreign key. Without teardown it reused an occupied table. With separate tables the item-void assertion at line 90 expected waste on start before ready. Nine stock-count scenarios are explicitly unimplemented and skipped. No item-void policy was changed to satisfy this test.
* Shift concurrency used a token longer than CHAR(16). A scratch length correction exposed financial-operation cleanup constraints. With teardown omitted the close attempt at line 87 was rejected where the test expects success.
* Full synchronized multi-terminal testing, hosted Auth/RLS, complete QR lifecycle, printer hardware, production-like load, audit remediation and a complete clean regression run remain outstanding.
