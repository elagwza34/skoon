# PRODUCTION ROLLOUT PLAN

## Hold release

1. Resolve the failures and verification gaps in TEST_RESULTS.md and obtain explicit Owner approval for any release. No application deployment or production database operation is authorized by this work.
2. Verify the target is the correct caf?, branch policy, Cairo reporting timezone, week start, active employee records, audit retention, shift rules and operational inventory policy. Validate existing migrations and the completed electronic-reference index against a disposable production-like clone. Escalate duplicate references for evidence-based reconciliation. Never remove financial history to make an index succeed.
3. No new schema or migration is required. Cashier assignment history is stored in AuditLog because the existing OrderResponsibilityHistory check excludes a cashier source. Do not relabel it as a manager assignment. No backfill or migration order is needed for this patch.
4. Review the dependency audit with the maintainer. Rehearse locked installation, Prisma validation, tests, production build and browser flows in a clean isolated environment. Verify read-only totals against independently reconciled receipts. Exercise high-volume print and XLSX, two terminals, shift closure, QR, kitchen and waiter updates.
5. After separate approval, retain a rollback artifact and verified backup. Schedule the release outside peak service. Monitor order conflicts, payment mismatches, stock and waste events, audit entries, authorization failures, response time and export memory. Compare paid and cancelled counts by event date.

## Rollback

Restore the prior approved application and lockfile if reconciliation fails. Preserve cashier assignment audit events, status history and all inventory, payment and refund records. The older UI may omit the new audit events and hide cancellation for served orders. Do not reverse completed cancellations by editing statuses or stock. Investigate discrepancies through existing authorized correction procedures.
