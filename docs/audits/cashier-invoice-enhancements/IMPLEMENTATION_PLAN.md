# IMPLEMENTATION PLAN

Extend existing waiter/status writers under shift and order locks. Require cashier compare-and-set, check target shift and account, record cashier reassignment in AuditLog alongside existing history. Avoid false manager labels or destructive constraint changes. Share Arabic confirmation controls. Check financial evidence and compensate remaining quantities through existing engine. Preserve waiter, manager and QR policies.

Add owner details and analytics, use one scoped report query for historical cashier tabs, aggregate persisted snapshots per invoice under repeatable read. Use Cairo local calendar boundaries, exact decimal arithmetic, bounded outputs, Arabic XLSX and standalone print. Retain thermal access. Verify with offline, fresh local PostgreSQL and browser fixtures, lint, build and audit. No deployment, live connections or historical writes.
