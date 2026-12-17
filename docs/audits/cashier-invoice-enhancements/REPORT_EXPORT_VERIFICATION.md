# REPORT EXPORT VERIFICATION

## Shared report

GET /api/staff/invoices accepts report=paid, cancelled or discount and format=json, xlsx or print. detail and receipt are scoped lookups. The legacy CSV remains creation-date based and is separately labelled. The Owner invoice board retains its original date controls and exposes a separate expandable event-date report in paid and cancelled tabs. /finance contains ????? ????????.

One repeatable-read transaction per response selects matching IDs ordered by event time and ID. Payment and refund aggregation occurs before hydration. Batches of 150 load historical lines, payments, waste and audit evidence. The server retains only the requested 25 rows, top ten and summaries for JSON. Print and XLSX retain all matches. Separate requests can see intervening commits.

The report rejects more than 50,000 matches for JSON, or 2,000 invoices or 15,000 lines per export, with an explicit error. Split large reports into non-overlapping date windows, then use invoice identifiers for dense single days. No partial file is returned. Transaction timeout is 45 seconds. Production-scale query plans and memory still require measurement. The older Owner administrative list continues to load its historical dataset.

## Workbook

fflate 0.8.4, MIT, is the only new runtime dependency. It packages the server-generated Open XML parts. There is no client spreadsheet parser. ExcelJS was evaluated and removed after an audit identified additional vulnerable transitive dependencies. The workbook uses RTL views, frozen headers, filters, numeric EGP, percentages, local dates and literal inline strings. A product named =coffee stayed a string. An independent openpyxl read of the HTTP response verified four Arabic tabs, filters, frozen rows, 27 invoice and item rows, zero formulas, 2,700 EGP discounts and 23,200 EGP net. Excel desktop was not launched.

## Print and UI

The standalone Arabic HTML contains the logo, event range, filter text, generating staff member, Cairo time, totals, invoice table and analysis. It uses A4 landscape, repeated header groups, row break rules and browser-dependent page numbers. Chrome opened the print tab from page two. Automated PDF capture suppressed the interactive dialog and honored CSS size. Three pages measured approximately 842 ? 595 points. All 27 rows and 23,200 EGP appeared in the print DOM. No navigation, sidebar, controls or receipt stylesheet. Physical printer output was not tested.

Local screenshots show synthetic records from browser acceptance. [Paid](screenshots/paid.png), [cancelled](screenshots/cancelled.png), [mobile](screenshots/mobile.png), [analytics](screenshots/owner.png), [Owner rows](screenshots/invoices.png), [details](screenshots/details.png), [reassignment](screenshots/change.png), [cancellation](screenshots/cancel.png).
