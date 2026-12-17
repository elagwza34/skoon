# Paid invoice reprint investigation

17 December 2026 · Skoon Café · Cashier thermal printing

## Executive summary

**Confirmed defect in Chrome pagination.** One paid invoice click produced one browser print call and **three complete receipts** in the original 80 × 297 mm PDF. Each page contained the same item, brand, payment method and footer. A workstation applying two copies to that document could produce six receipts. No live workstation or printer was inspected, so six is a projection.

The correction isolates one receipt in normal document flow and consumes a single operation per action. Cashier permissions, payment code paths on the server, ledger logic and inventory remain unchanged. There was no deployment, printer submission, production database activity or queue management.

## Evidence and original execution flow

1. The cashier page in `src/app/(app)/cashier/page.tsx` renders `CashierWorkspace`. Its five-second router refresh updates data. On the cashier paid tab, `src/components/cashier/cashier-workspace.tsx` selects `InvoiceReports` with thermal actions enabled. Other roles using the fallback list enter `InvoiceBoard`.
2. In `src/components/reports/invoice-report.tsx`, the row's standalone إيصال button previously called `download(r.id)`. It fetched `GET /api/staff/invoices?receipt=<id>`, stored the invoice, and cleared busy in finally before printing finished. No nested print handler or payment POST was involved.
3. `src/app/api/staff/invoices/route.ts` enforces session, role and branch checks, then calls report authorization, `reportDetail` in `src/lib/invoice-report.ts`, the paid-status guard, and `getCashierInvoices` in `src/lib/staff-invoices.ts` by order ID. The response is a read-only receipt snapshot. Duplicate GETs cannot print by themselves.
4. `src/components/cashier/thermal-receipt-preview.tsx` previously mounted with autoPrint. An effect checked a component-local ref. The print handler set a body class and waited for the logo or a timeout. A layout effect scheduled `window.print()` on an animation frame after updating print time. An afterprint listener reset state. The local ref did not survive actual remounts. The timer and image handlers could outlive the preview. A thrown call or missing event could leave the preview locked.
5. `src/components/ui/modal.tsx` portals a native showModal dialog to the body. The original print rules in `src/app/globals.css` hid other content with visibility, retaining its layout. The absolutely positioned receipt remained inside a fixed, top-layer dialog. Chrome paginated the paid list and repeated that dialog on each sheet. The local fixture had 27 paid records with 25 rows on page one. PyMuPDF extracted 330 characters and one coffee line on **each of three sheets** from one click and one intercepted call.
6. Removing the list from layout fixed the short case. An intermediate long-receipt check showed four repeated sheets because Playwright had forced screen media. That result was a harness error. Resetting emulation to the browser default restored print CSS. A control with the dialog restyled to static also paginated correctly. The final solution freezes the receipt outside the dialog to isolate it from live updates and modal styles. The original reproduction used default PDF print media.
7. Chrome handles preview or kiosk submission, followed by the workstation driver, Windows spooler and XP80TS. This last segment is outside the browser's observable boundary. The local printer inventory had no XP80TS. No app print queue, background retry worker, ESC/POS stream, paper-feed instruction, service bridge, copy-count API, queue acknowledgement or printer-side completion callback was found.

### Other entry points

* In `src/components/cashier/invoice-board.tsx`, the legacy invoice list and settlement modal open a preview on request. Successful electronic settlement opens it with the persisted invoice. Cash settlement retains its explicit paid-receipt button. `src/lib/receipt-settlement.ts` and `src/lib/receipt-display.ts` continue to calculate displayed amounts, type labels and time.
* In `src/components/pos/pos-checkout.tsx`, successful takeaway payment with an invoice opens the same preview. Order creation, payment idempotency and kitchen dispatch retain their existing logic.
* The A4 report in `src/lib/invoice-report-export.ts` has its own window.onload print action in a separate document. Table QR and kitchen print buttons are independent. The older owner invoice board's printInvoice routes to CSV. None of these participates in thermal reprinting.
* No loop, dual frontend/backend submission, nested button propagation, polling-triggered print, or repeated call was needed to reproduce the failure. Remounts, stale callbacks and overlapping clicks were separate reliability risks. Driver multiplication or spooler retries at the café remain unconfirmed.

## Corrected flow and changed files

* `src/components/cashier/cashier-workspace.tsx` supplies the current staff ID. `src/components/reports/invoice-report.tsx` separates reprint from export. It takes a synchronous request lock, disables receipt actions during fetch and preview, aborts on unmount or after 15 seconds, checks the response ID and never retries.
* `src/components/cashier/invoice-board.tsx` and `src/components/pos/pos-checkout.tsx` pass a fresh event-issued request instead of a persistent auto-print flag. No request exists on ordinary page mount. A manual repeat gets a new ID.
* `src/components/cashier/thermal-receipt-preview.tsx` stages only an explicit request, cleans up both logo listeners, the 1.5-second logo timeout and the frame, and commits the timestamp before snapshotting. The preview blocks dismissal and printing while pending. Failure or a missing browser event produces an Arabic warning to inspect the printer.
* New `src/lib/receipt-print.ts` owns one in-flight operation per browser document. It clones just the rendered RTL receipt, consumes the request before calling print and removes the snapshot, timer, body class and listener on dialog end, error, teardown or 60-second uncertainty timeout. Completed and in-flight requests cannot submit again. No persistent queue or retry exists.
* `src/app/globals.css` removes all other body children from print layout, keeps the snapshot in normal flow and allows item lists to split between rows. Individual rows and totals retain break protection. The rules apply only during thermal printing.
* `tests/receipt-browser.cjs` adds Chrome, Strict Mode, PDF and data-integrity coverage. `docs/THERMAL_RECEIPT_PRINTING.md` records the workstation policy. This report documents the release gate. Earlier work in the shared tree is outside this change.

## Diagnostics and copies

The client uses structured console events under `receipt.print`. No dedicated client printer telemetry service was found. Records contain operation ID, invoice ID, staff ID where supplied, source, browser-document copy counts, event time, submission time, terminal flag, status and unavailable printer acknowledgement. No invoice contents, totals, credentials or payment details are logged. Disabled buttons prevent events entirely. Guarded duplicate calls log duplicate-suppressed.

A browser-call denotes one invocation attempt. Dialog-ended may include cancellation. Submission-error, unknown and fetch-failed never automatically retry. Submitted copies describe the app handoff only. A browser exception cannot establish whether a job reached Windows. Cross-tab actions are independent.

The repository's prior full audit D21 recorded no application copy multiplier. The browser-only setup guide likewise provided no app copy selector. To preserve the reported two-copy workflow, the app emits one document and the workstation must apply the effective two-copy setting **once**. No second JS call or duplicate markup was added. Chrome cannot read the effective driver copy count. Both layers set to two can still yield four copies. An effective setting of one yields one copy.

## Regression results

**Local PASS for all 21 simulated scenarios.** The physical submission count is **zero for every row**. Chrome's window.print was replaced before page load. Calls below are intercepted attempts, not Windows jobs. Counts are per action or the additional effect of the stated event. Rows reuse observations and are not additive.

| # | Scenario and expected result | Observed | Logical operations | Mock calls | Physical | Result |
|---|---|---|---:|---:|---:|---|
| 1 | One paid click opens one job | One GET, one target, one 80 mm sheet | 1 | 1 | 0 | PASS |
| 2 | Double click collapses to one | Two immediate DOM clicks, one GET | 1 | 1 | 0 | PASS |
| 3 | Twenty rapid clicks collapse to one | One GET and one invocation | 1 | 1 | 0 | PASS |
| 4 | Same invoice after completion is allowed | Manual repeat and list repeat used fresh IDs | 1 each | 1 each | 0 | PASS |
| 5 | Two different invoices print separately | Distinct receipt URLs and operation IDs | 2 | 2 | 0 | PASS |
| 6 | Page reload does not print | No call on return to paid list | 0 | 0 | 0 | PASS |
| 7 | Tab navigation does not print | Open invoices and back, count unchanged | 0 | 0 | 0 | PASS |
| 8 | Rerender does not repeat | Filter refresh, same-key rerender and completed remount added no calls | 0 | 0 | 0 | PASS |
| 9 | Automatic refresh does not replay | Observed cashier refresh with preview present, count stayed five | 0 | 0 | 0 | PASS |
| 10 | Strict Mode prints only explicit work | Bare mount zero, trigger once, in-flight and completed resubmissions suppressed | 1 | 1 | 0 | PASS |
| 11 | Simulated disconnect must not retry | Mock threw, submission-error and lock release | 1 | 1 threw | 0 | PASS |
| 12 | Reconnect waits for intent | Online event zero, later explicit request accepted | 0 then 1 | 0 then 1 | 0 | PASS |
| 13 | Network timeout aborts without printing | Shortened 15 s timer, delayed response ignored | 1 | 0 | 0 | PASS |
| 14 | Duplicate GETs cannot print | Two HTTP 200 responses, no browser call | 0 | 0 | 0 | PASS |
| 15 | Missing acknowledgement does not retry | Shortened 60 s timer, unknown status, no extra call | 1 | 1 | 0 | PASS |
| 16 | Normal payment auto-prints once | Real cashier settlement UI with one intercepted successful card response, matching invoice number | 1 | 1 | 0 | PASS |
| 17 | One document with effective two-copy workstation | One short sheet, simulated multiplier two yields two identical copies | 1 | 1 | 0 | PASS mock |
| 18 | Correct thermal widths and continuation | 71.5 mm on 80, 50 mm on 58 within 0.1 mm. One page each. 42 lines across three pages exactly once | 1 each | 1 each | 0 | PASS |
| 19 | Arabic RTL retained | RTL section, Arabic totals and notes, payment label extracted from PDFs | 1 per sample | 1 | 0 | PASS |
| 20 | Reprint leaves records unchanged | No staff API writes and matching before/after counts and row hashes across 17 tables | 9 | 8 incl. throw | 0 | PASS |
| 21 | Unauthorized access rejected | Waiter receipt GET returned 403 | 0 | 0 | 0 | PASS |

Row 20 spans five initial print actions, an aborted fetch, a simulated throw, an uncertain call and a long invoice. The two direct GETs are reads only. The later mock payment test is separate. The hash check covers orders, order items and status history, payments, shifts, refunds, financial movements and operations, handovers, inventory transactions, items, batches, reservations and allocations, invoice debts, waste events and audit logs. It compares sorted hashes of complete rows plus counts, including unchanged empty tables.

### Verification environment and commands

* Local PostgreSQL 17 on loopback using disposable `sokoon_invoice_test`, synthetic cashier, waiter and owner identities, a mock local auth provider and a production Next.js build at 127.0.0.1 port 55490. No real account or printer required.
* `npm test` passed 463/463. `node --require ./tests/node-userinfo-workaround.cjs --import tsx --test tests/cashier-invoice-postgres.test.ts` passed 11/11 with the local fixture guard. Other historical financial suite issues are recorded separately in `docs/audits/cashier-invoice-enhancements/TEST_RESULTS.md`.
* `npm run typecheck`, `npm run lint`, `git diff --check` and `npm run build` passed. Next reported the existing ESLint plugin detection warning. Standalone ESLint ran with zero warnings permitted.
* `node tests/invoice-browser.cjs` passed all three roles. The 16 checks in `scripts/test-ui-ux-browser.cjs` passed using a temporary runner with installed Chrome and temporary artifact output.
* `node tests/receipt-browser.cjs` uses the same isolated storage-state files as invoice-browser, a paid list with at least two records, a synthetic open DEMO order, local psql on PATH and Playwright on NODE_PATH. Set SOKOON_BROWSER_FIXTURES to the isolated directory. For text checks set RECEIPT_PYTHON to the Python executable with PyMuPDF available. PyMuPDF was installed only under a temporary test directory. Outputs there include after80.pdf, after58.pdf and long.pdf. No project dependency was added.

## Remaining risks and acceptance checklist

Browser events cannot establish physical delivery, driver scaling, cut boundaries or job recovery after USB loss. The timeout is an uncertainty signal. Windows may still hold an earlier submission. The two-copy result depends on a verified workstation configuration. The mock settlement response tests client behavior. It does not certify a live payment or every terminal integration.

Before enabling this release for cashiers, use a staging workstation and controlled test data.

- [ ] Record XP80TS driver version, USB port, Chrome version, cashier profile, paper form and kiosk flags. Check outstanding jobs without clearing queues.
- [ ] Choose 80 mm roll, 100% scale, no headers, footers or added margins. Confirm the effective multiplier is two in exactly one place. Verify normal and kiosk profiles separately where used.
- [ ] Print one short paid receipt from a full list. Confirm a single browser operation and exactly two complete copies. Record spooler entries, cut positions and paper feed.
- [ ] Confirm long receipts contain every row exactly once per copy. Inspect Arabic shaping, logo, item variants, notes, discounts, totals, tender, change and timestamps. Check 58 mm separately on compatible equipment.
- [ ] Exercise double click, refresh, intentional repeat, and original cash and electronic workflows with test orders. Check permissions and unchanged reprint balances.
- [ ] Simulate a disconnect only on isolated equipment. Inspect queue and paper on recovery before any repeat. Capture signed operator acceptance.

## Deployment and rollback

1. Review the listed files together with the paid-report dependencies already in the shared worktree. Package a reviewed revision through the normal build pipeline. Save the current release identifier and workstation settings. No database migration, auth change or new service is needed.
2. Deploy to staging first. Run the checks above and record operator acceptance. After approval, release to one cashier workstation, reload the client to obtain matching CSS and JS, and compare operation IDs with spooler observations before broader rollout.
3. If duplication, truncation or unexplained output recurs, pause reprints. Record operation IDs and inspect the queue. Restore the previous known-good artifact and recorded workstation settings, then reload clients. If the earlier artifact has the original defect, keep thermal reprinting paused until verified. Never replay payments or print requests as a rollback step. No database restore or queue deletion is involved.

**Decision — GO for isolated hardware acceptance. NO-GO for unattended production rollout** until XP80TS and effective copy-count acceptance are recorded.
