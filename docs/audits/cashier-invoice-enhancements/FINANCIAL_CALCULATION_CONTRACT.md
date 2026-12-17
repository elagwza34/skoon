# FINANCIAL CALCULATION CONTRACT

## Historical sources

The invoice is Order. Its unique orderNumber is the displayed invoice identifier and its id identifies the order. There is no separate invoice issuance timestamp. Historical report lines use OrderItem.productName, productVariantSnapshot, unitPrice, quantity and lineTotal. Unit price times quantity gives the pre-discount line amount. No live menu joins or tax recomputation are used for the report. Employee names and table numbers are current labels on recorded identities.

* Gross is itemsSubtotal. Applied discount is discountAmount once, including itemDiscountAmount. Invoice-only discount equals the difference. The open invoice engine applies line reductions first and invoice discounts only to eligible residual amounts. Snapshot tax follows discount allocation. No separate service charge is persisted.
* Net before tax is gross less the recorded combined discount. Final is persisted Order.total. Failure of gross less discount plus tax to equal final, or combined discount below item discount, marks the discount unknown. Missing type, actor, reason or approval metadata cannot establish a zero. Historical defaults indistinguishable from a genuine balanced zero require independent receipt evidence. Conflicting line sums are not used to reallocate the order discount.
* Report percentages divide combined discounts by gross pre-discount merchandise, including excluded products. This measures the whole basket, not the configured percentage on discountEligibleBase. Zero denominator returns zero. Average discount divides by discounted invoice count. Values use Prisma Decimal with two-decimal display. Excel money remains numeric. Browser chart scaling does not feed calculations.
* Payment cohort requires a non-cancelled paid or refunded order, confirmed payment evidence covering total and final payment date in range. Each payment uses confirmedAt or createdAt for cash and legacy records. Original paid includes completed and legacy refunded payments. Subtract COMPLETED refund amounts per payment once. A legacy refunded payment contributes its full reversal instead of an additional refund sum. Pending refunds do not affect totals. No payment date is inferred from order creation for fully discounted unpaid orders.
* Net collected is original paid less confirmed refunds. Post-refund invoice value includes tax. These are distinct from revenue recognition. A 1,000 gross invoice, 100 discount, no tax and 200 refund produces 900 final and 700 collected. Original discounts persist through refund. A separate measure covers invoices with no refund. No proportional allocation of partial refunds is assumed.
* Owner analytics also shows all cancellations and executed refunds for the date period independently of paid filters. Cancelled face values are operational, outside sales. Payment groups count transactions. Discount type and reason count applications. Employee groups count an invoice once per applying employee. Gross across employee groups may overlap. Never sum dimensions.
* A POS creation audit or explicit discount change can identify an actor. Older notes-only edits and missing line IDs are ambiguous. New invoice.edit records persist discountChanged and the applicable line ID. Unknown actors remain ??? ????. Do not infer an actor from checkout. No historical backfill was performed.

## Calendar

Africa/Cairo, financialDayBoundary, inclusive first midnight to exclusive next local midnight. Saturday starts the new report week by assumption. Existing rolling windows remain unchanged. Business dates reflect the reporting event, independently of shift opening and closing. Shift IDs are references, not posting dates. Refund execution time is distinct from payment cohort date. Do not retrofit a ledger posting date where none exists.

## Reconciliation

Compare ambiguous records with archived receipts, status changes, payment references and immutable audit records in a restricted read-only review. Submit a discrepancy list for Owner approval before any separate reconciliation. Never use current pricing to fill a gap.
