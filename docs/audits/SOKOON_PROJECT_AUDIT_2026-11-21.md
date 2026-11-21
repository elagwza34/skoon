# Sokoon project audit

**21 November 2026 · Commit `cc4ef59`**

The current checkout has three high-priority cash-handling findings and a dependency remediation requirement. The default test command passes. It includes cash service fixtures and leaves the Main Safe screen and PostgreSQL cash mutations to separate checks. Treat the cash changes as a release hold until the branch, amount, and reconciliation checks pass.

## Scope and method

Sokoon combines an Arabic-first, RTL café site and guest QR ordering with a role-based operations and back-office system. The repository contains 37 page files, 85 API route files, and 108 component files. This audit inventoried those surfaces and examined representative flows and shared components, with extra attention to Main Safe and fixed float because those changed after the previous UI/UX audit.

- Guest and public. Landing navigation, menu, QR entry and fallback, cart, tracking, login, responsive layout, and media.
- Operations. Waiter and table workspace, kitchen refresh, POS and cashier settlement, receipts, and role navigation.
- Back office. Owner dashboards and invoices, finance, Main Safe, fixed float, payroll, and representative report and inventory boundaries.
- Engineering. Default tests, source and policy inspection, lint, typecheck, Prisma validation and migration, build, browser regression, and dependency inventory.

UI/UX Pro Max returned applicable focus, text contrast, and RTL restaurant guidance. Its Next.js search returned generic guidance for a newer version of the framework, so this audit used the checked-in implementation and the skill's general rules for stack-specific evaluation. Accessibility criteria came from [WCAG 2.2](https://www.w3.org/TR/WCAG22/). The [16 November remediation record](ui-ux-2026-11-16/REMEDIATION.md) covers the earlier 29 findings.

## High priority

### H1 · Main Safe silently chooses a branch for cross-branch owners

**Source-confirmed.** The cross-branch owner has a null branch in [session.ts](../../src/lib/session.ts#L107). Main Safe reads and all three writes then use the first active branch ordered by ID. The screen displays neither the chosen branch nor a selector, and POST carries no branch. In a two-branch deployment, an owner can record cash in the first branch while intending to operate on the second. The fixed-float landing page also defaults to the first branch. [staff-float.ts](../../src/lib/staff-float.ts#L239) · [main-safe-board.tsx](../../src/components/main-safe/main-safe-board.tsx#L29)

**Acceptance.** In a two-branch fixture, branchless reads and writes require explicit selection for the cross-branch owner. Review and submit a movement for branch B, then verify that branch A is untouched and that the ledger identifies B.

### H2 · Main Safe checks floating-point money and posts rounded values

**Source-confirmed.** The API accepts positive finite values with any fractional precision. The service compares floating-point balances and writes `amount.toFixed(2)`. The implementation admits a positive value such as `0.001` that rounds to zero and can reject an exact-cent balance of 0.10 because JavaScript evaluates `0.30 - 0.20 < 0.10` as true. The screen accepts decimal input with the same permissive conversion. [Main Safe route](../../src/app/api/staff/main-safe/route.ts#L46) · [staff-float.ts](../../src/lib/staff-float.ts#L445)

**Acceptance.** Validate amount format and storage range at the service boundary. Calculate with integer cents or database decimals. Test exact-balance withdrawal and transfer, sub-cent rejection, maximum value, and Arabic keyboard input.

### H3 · Baseline reconciliation can race with a Main Safe transfer

**Source-confirmed lock mismatch.** Baseline reconciliation holds a `fixed-float-baseline` lock, reads the previous net, then writes the offset and verified baseline. Transfers lock `main-safe` and `shared-float`, and can post before a baseline exists. The transactions can therefore overlap between the reconciliation read and write. Acceptance requires a PostgreSQL concurrency test to establish the outcome for the intended cutoff. [Baseline transaction](../../src/lib/staff-float.ts#L153) · [Transfer transaction](../../src/lib/staff-float.ts#L489)

**Acceptance.** Define how transfers before and after the physical count are handled. Serialize the operations on the same fixed-float lock and verify that the confirmed balance and the paired ledger entries agree under concurrent execution.

## Medium priority

| Finding | Evidence and impact | Acceptance |
|---|---|---|
| M1 · Financial actions lack a review step | Three adjacent buttons immediately submit owner cash actions. Success feedback has no live status. The shared pending flag disables actions without identifying the active operation. [Main Safe controls](../../src/components/main-safe/main-safe-board.tsx#L71) | Show action, branch, amount, and reason before posting a withdrawal or transfer. Announce pending and success states. Verify keyboard focus and retry after a lost response. |
| M2 · Retry state is reused across edited Main Safe requests | The client rotates one idempotency key only after a successful response. The same-action request with changed inputs after an uncertain outcome can receive a fingerprint conflict. Different actions have separate server operation types, so the same client key does not prevent a different action from posting after an uncertain response. [Client state](../../src/components/main-safe/main-safe-board.tsx#L19) · [Server replay contract](../../src/lib/staff-float.ts#L427) | Bind recovery to a frozen operation payload and provide a clear path to check its outcome before starting a new one. |
| M3 · Baseline screens have inconsistent capabilities | The direct route asks a branchless owner to choose a branch but renders only a message. Its form lacks the legacy reconciliation option exposed inline on the fixed-float page. The direct form uses placeholders as labels and its error lacks live semantics. [Direct route](../../src/app/(app)/fixed-float/baseline/page.tsx#L4) · [Direct form](../../src/components/fixed-float/baseline-board.tsx#L6) · [Inline form](../../src/components/fixed-float/fixed-float-board.tsx#L87) | Use one branch-aware, labeled form with equivalent reconciliation options from each entry point. |
| M4 · Payroll controls lack explicit names | Employee and operation selectors and the period date fields lack associated labels, so their purpose can be unclear in a screen-reader controls list. [Payroll board](../../src/components/staff/payroll-management-board.tsx#L46) | Associate persistent Arabic labels with each control and distinguish start date from end date. Verify the accessible names. |
| M5 · Safe ledger and spend check use different status filters | The displayed balance sums all fetched rows of the selected types. The withdrawal and transfer paths sum only posted rows. If relevant non-posted rows exist, the screen and the spend check can disagree. The read also loads full history into Node before returning only 300 rows. [Summary](../../src/lib/staff-float.ts#L355) · [Spend check](../../src/lib/staff-float.ts#L445) | Share a posted-balance predicate, aggregate in PostgreSQL, and paginate history with a stable tie-breaker. Validate posted and non-posted fixtures. |
| M6 · Ledger guidance can lead to an unsupported entry | The Main Safe note suggests making a deposit whenever transfer funds are insufficient. The deposit writer records external funding. Following the note without actual funding would inflate recorded cash. [UI guidance](../../src/components/main-safe/main-safe-board.tsx#L79) · [Deposit writer](../../src/lib/staff-float.ts#L402) | Ask users to reconcile available physical cash and record only verified funding. |
| M7 · CI cannot validate Prisma without fixture configuration | The quality workflow runs Prisma validation without setting datasource variables. Validation on the exported schema with no local environment returned `P1012` for `DIRECT_URL`. [Workflow](../../.github/workflows/quality.yml#L19) · [Datasource](../../prisma/schema.prisma#L16) | Supply inert fixture URLs for schema-only validation. Add a separate isolated migration and ledger integration job and run the browser regression in CI. |
| M8 · Deployed Supabase data exposure remains unverified | The SQL policy package labels itself review-only. Its README describes a 25-table snapshot and does not establish live coverage for later tables. The checked-in session code resolves roles from the server-side user record. [Policy readme](../../supabase/policies/README.md#L1) · [Staff session](../../src/lib/session.ts#L42) | Compare live Data API exposure, grants, and RLS for every exposed table in an authorized environment. Validate anonymous, cross-branch, staff, and owner read boundaries. |
| M9 · The inactive QR preview pushes actions down | Browser screenshot at 375 px shows a blank 343 px square before the two actionable controls. The camera button begins around 706 px from the top. A short phone or landscape viewport can hide both actions below the initial view. [Scanner layout](../../src/app/(public)/scan-qr/page.tsx#L128) | Put camera start and manual selection before the inactive preview, or collapse the preview until startup. Check both actions on a 375 × 667 phone and in landscape. |
| M10 · Manual table selection does not distinguish branches | The guest fallback fetches active tables across branches. The tiles display number, name and capacity without a branch. Repeated table numbers can send a guest into the wrong menu and order flow. [Manual table picker](../../src/app/(public)/select-table/page.tsx#L17) | Select or clearly identify the branch before listing tables. Verify the fallback with the same table number at two shops. |
| M11 · Guest navigation nests buttons inside links | Order type wraps both dine-in and back buttons in links, and the picker uses the same back pattern. Nested interactive elements can create duplicate stops and conflicting semantics. [Order type](../../src/app/(public)/order-type/page.tsx#L25) · [Table picker](../../src/app/(public)/select-table/page.tsx#L53) | Render each navigation action as one styled link. Verify a single tab stop and activation with Enter. |
| M12 · Two PostgreSQL regressions need test maintenance | The handover scenario sets up an owner-only baseline as a manager and stops with 403 before reaching shift close. Its expected close behavior also conflicts with the current passing offline case. The refund scenario compares unordered database reads, first by branch and then by IDs, and failed at the audit-log array comparison. [Handover fixture](../../tests/cash-handover-postgres.test.ts#L131) · [Current offline contract](../../tests/cash-handover-offline.test.ts#L168) · [Refund fixture](../../tests/cash-refund-postgres.test.ts#L123) | Use the owner fixture and reconcile the shift-close expectation against the current product rule. Sort both refund snapshots by ID and rerun the test to verify existing audit rows. |
| M13 · The font and QR scanner carry first-load cost | The root layout loads a 599,548-byte TTF and the emitted static asset is the same size on disk. The production build reports 219 kB of first-load JavaScript on the scanner compared with 126 kB on the homepage. The scanner library is eagerly imported even for guests who choose the manual fallback. The landing hero depends on a remote image. [Font initialization](../../src/app/layout.tsx#L10) · [Scanner import](../../src/app/(public)/scan-qr/page.tsx#L6) · [Hero image](../../src/components/public/landing-hero.tsx#L17) | Measure transfer size and LCP under a throttled mobile connection. Compare WOFF2 with equivalent glyph coverage, defer the QR library until camera startup, and test the hero when its image provider is unavailable. |

## Low priority

| Finding | Evidence and acceptance |
|---|---|
| L1 · Untranslated or corrupt text in operational views | Main Safe displays internal account and movement identifiers directly. Cashier invoice rows contain literal `ΓÇö` and `┬╖`. Use the Arabic label mappings and correct the source punctuation. Test missing names, payment method labels, and mixed Arabic/Latin references. [Main Safe ledger](../../src/components/main-safe/main-safe-board.tsx#L94) · [Cashier invoices](../../src/components/cashier/invoice-board.tsx#L138) |
| L2 · Duplicate main landmarks | Main Safe renders a `main` inside the staff shell's `main`. Use a section or neutral wrapper for the board. Confirm one main landmark and a working skip link. [Main Safe board](../../src/components/main-safe/main-safe-board.tsx#L51) · [Staff shell](../../src/components/layout/app-shell.tsx#L55) |
| L3 · Ledger timestamps follow the runtime timezone | Main Safe passes a locale without an explicit timezone. The shared formatter similarly relies on the runtime timezone. Test receipt and ledger timestamps around Cairo midnight with server and device timezones set differently. [Ledger timestamp](../../src/components/main-safe/main-safe-board.tsx#L99) · [Shared formatter](../../src/lib/format.ts#L51) |
| L4 · Login and order-type pages omit landmark or heading semantics | Browser inspection at four widths found no main landmark on either page and no level-one heading on login. Add a main landmark and promote the visible login title to an `h1`. Check landmark and heading navigation. [Login form](../../src/components/auth/login-form.tsx#L32) · [Order-type page](../../src/app/(public)/order-type/page.tsx#L16) |

## Dependency review

`npm audit --omit=dev` reported **7 affected package entries, 6 high and 1 moderate**. Counts include transitive entries. Upgrade Next.js to the patch suggested by the registry, `15.5.29`, and rerun build and browser checks. Its inventory includes nested PostCSS. Assess Zod 4 compatibility and whether Prisma CLI and its configuration dependencies are present in the deployed runtime before planning the Prisma major upgrade. The package inventory alone does not establish runtime reachability. [Next.js advisory](https://github.com/advisories/GHSA-7qx7-33qx-rqx2) · [PostCSS advisory](https://github.com/advisories/GHSA-qx2v-qp2m-jg93) · [Zod advisory](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) · [Prisma transitive advisory](https://github.com/advisories/GHSA-7589-6fvf-x4pw)

## Verification and release evidence

| Check | Result |
|---|---|
| `npm test` | 448 passed, 0 failed, 0 skipped. Includes fixture and source-contract tests across guest, auth, waiter, cash, payment, payroll and reporting flows. |
| `npm run lint` | Passed with the zero-warning limit. |
| `npm run typecheck` | Passed. |
| `npm run build` | Production build passed from the workspace with inert local service configuration. Next.js emitted an ESLint plugin-detection advisory. The standalone lint command passed. A preliminary exported build using a cross-drive dependency junction failed to resolve Next.js entry points. |
| `prisma validate` | Passed with inert local datasource URLs. Clean exported schema without datasource variables failed with `P1012`. |
| Fresh PostgreSQL 17 migrations | All 26 passed in a disposable database with `anon` and `authenticated` roles. Plain PostgreSQL without those Supabase roles stopped with `P3018` at the HR foundation migration. |
| Financial remediation integration | Six Node test results passed, including the parent and five scenarios. Covered electronic references, transfer replay and reversal, payroll transitions, advances, and rejection of unbacked funding reversal. Baseline-versus-transfer concurrency remains uncovered. |
| Handover, refunds and table-workspace integration | 25 passed, 4 reported failures including two failed parent suites. The table-workspace suite passed. The two failed leaf scenarios are documented in M12. |
| Chromium regression | 16 passed, 0 failed, 0 page errors on the warmed dev server. Covered fake-camera first start, signed-out staff protection, drawers, nested dialogs, dropdowns, chart data, cart recovery, kitchen freshness, search, tracking and 58/80 mm receipt fixtures. An earlier cold run exceeded navigation timeouts and did not load the styles used by its receipt fixture. The warmed run loaded the styles and passed. |
| Public reflow probe | Homepage, login, order type and QR scanner returned HTTP 200 at 320, 390, 768 and 1440 px. All 16 checks reported Arabic RTL and no document-wide horizontal overflow. |

The browser test uses real guest pages and fixture-rendered staff components. Hardware, screen-reader use, live Supabase configuration, production performance, and full authenticated journeys require separate evidence. The audit made no changes to application code or remote data.

## Release checks

1. Close H1–H3 and repeat cash acceptance with two branches, exact-cent money, replay after a lost response, and the baseline/transfer overlap.
2. Walk one authenticated shift end to end on an isolated environment. Scan a real table QR, place and modify an order, dispatch and acknowledge it in the kitchen, settle and refund it at the register, print both receipt sizes, then close and hand over the shift.
3. Verify owner and manager controls, payroll labels, keyboard access and live statuses in Arabic. Test Arabic on a physical phone with a screen reader, camera permission denial, and reduced motion.
4. Run staging checks for inventory receiving, counts, and waste, then HR attendance, payroll calculation and approval, and shift reporting around Cairo midnight. Compare the result to independent ledger and stock totals.
5. Verify the deployed RLS and role matrix, run the dependency audit on the release artifact, and collect production performance and physical print evidence.
