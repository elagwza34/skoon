# REQUIREMENTS GAP MATRIX

Baseline classification by request section. Verification here means static source inspection only.

| Sections | Classification | Evidence |
|---|---|---|
| 1?3 stack, safety, audit | Implemented and verified | package.json, local tree and companion audit |
| 4.1?4.4 cashier reassignment | Missing | manager-only writer and table UI |
| 4.5?4.6 history, locks | Partially implemented | OrderResponsibilityHistory source constraint, missing stale check |
| 5.1?5.5 policy, confirmation, payment | Defective | TRANSITIONS, InvoiceEditor, deleteOrderSafely |
| 5.6 mixed waste | Defective | requested quantity exceeds remaining units |
| 5.7 occupancy | Implemented and verified | isActiveTableOrder excludes cancelled |
| 5.8 audit | Partially implemented | order.cancel reason only |
| 6.1?6.3 owner rows, history | Partially implemented | owner-invoice-board.tsx, persisted totals |
| 7.1?7.5 analytics | Missing | owner-finance-board.tsx |
| 7.6 partial refund allocation | Blocked | Refund has no allocation |
| 8?9 all filters, cards, breakdowns, tables | Partially implemented | InvoiceBoard client tabs |
| 10?11 workbook, A4 | Missing | CSV and thermal only |
| 12?13 shared queries, precision, dates, UX | Partially implemented | invoice-discounts, financial-calendar, RTL boards |
| 14 role enforcement | Defective | CSV kitchen access, stale dispatch |
| 15?16 tests | Conflicting | served terminal assertions, missing scenarios |
| 17 schema | Conflicting | history source whitelist excludes cashier |
| 18?20 validation and release | Missing | pending implementation |
