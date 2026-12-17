# ORDER CANCELLATION AND INVENTORY MATRIX

## Order lock and compensation

POST /api/staff/orders/[id]/status uses transitionOrderStatus. A cashier needs an open branch shift and a reason of 3?255 trimmed characters. The UI sends the observed order version. The legacy status API also accepts requests without a version and always rechecks the locked status and payments. Confirmation is a UI step. No separate supervisor authority is required.

| Evidence | Action |
|---|---|
| Pending or new, including dispatched, untouched line | Release active reservation remainder. No physical movement. |
| Preparation started with no ready count | Treat the started line as in preparation under the existing line policy. Waste remaining unserved units against active reservations. |
| Positive prepared count | Waste the prepared count less served units. Release remaining holds. |
| Mixed ticket | Apply the evidence above per non-void line. Never apply one state to the entire ticket. |
| Fully served | Preserve consumed stock and original movement. No additional deduction, automatic stock return or invented waste. Reference consumption in order.cancel. |
| No reliable prepared waste cost | Display unavailable or incomplete. Do not use selling price or current cost. |
| Partial, paid, pending, processing, refunded, or any refund record | Reject ordinary cashier cancellation and reassignment. Review payment confirmation or the existing authorized refund workflow. |
| Already cancelled | Reject repeat transition. |

The existing engine uses proportional remaining quantities, batch availability, FIFO costs and physical allocations. Prepared waste can create employee accountability under the existing rule. Failures roll back status, reservations, movements, history, notification and audit together. A previously assigned invoice debt remains preserved as an annotation. It is not a confirmed collection. Debt views already recognize cancelled orders.

Occupancy derives from activeTableOrderWhere. No blanket table release or reservation write occurs. Other active orders remain visible. Item void is a distinct operation with its own preparation rule. The older inventory regression expects waste immediately on item start, while staff-order-item-void.ts uses preparedQuantity. This discrepancy remains for review outside whole-order cancellation.
