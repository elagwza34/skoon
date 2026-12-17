# RBAC VERIFICATION

## Authority

| Actor | Order changes | New GET /api/staff/invoices data and exports |
|---|---|---|
| Owner | Existing read-only operational supervision | Cross-branch invoice details, paid, cancelled and discount analysis |
| Cashier | Own branch and open shift. Reassignment and cancellation through served, subject to payment checks | Own branch across staff and shifts, paid and cancelled only. No shift required for reporting. |
| Manager | Existing reassignment with reason, original cancellation stages only | No new report access. Existing authorized CSV retained. |
| Waiter | Existing assigned operations and independently authorized exceptions only | Denied |
| Kitchen | Existing preparation operations | Denied |

getStaffSession resolves active undeleted employees. The report service verifies database identity, role, active profile and cashier branch again under repeatable read. query parameters cannot set role, actor or branch. Unauthorized details and thermal receipt lookup require the same scoped lookup. CSV now also rejects kitchen. New queries do not select salary, PIN hashes, safe balances or unrelated employee data.

Cashier mutations recheck locked shift, account, branch, order and payment state. Reassignment compares previousWaiterId and expectedUpdatedAt. Destination user, active profile and shift are checked. Order mutations recheck responsibility on dispatch and whole-order service. Handover and table-transfer writes condition on the observed sender and current order state. Existing special order cancellation grants and audited emergency serving retain their separate policy.

Browser verification used disposable local identity fixtures and real Next middleware, page guards, API and PostgreSQL. Waiter JSON, XLSX and print were denied. Cashier discount analytics and branch overrides were denied. Inactive account, missing shift, stale waiter, kitchen and cross-branch cases were exercised in the service tests. Hosted Supabase Auth, live RLS, branch configuration and real role provisioning were not contacted. No database grants changed.
