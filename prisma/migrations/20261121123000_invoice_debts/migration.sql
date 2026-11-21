CREATE TABLE "invoice_debts" (
    "order_id" BIGINT NOT NULL,
    "debtor_id" UUID NOT NULL,
    "assigned_by_id" UUID NOT NULL,
    "amount" DECIMAL(10,2) NOT NULL,
    "paid_at_assignment" DECIMAL(10,2) NOT NULL,
    "reason" VARCHAR(255) NOT NULL,
    "assigned_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "invoice_debts_pkey" PRIMARY KEY ("order_id"),
    CONSTRAINT "invoice_debts_positive_amount" CHECK ("amount" > 0 AND "paid_at_assignment" >= 0),
    CONSTRAINT "invoice_debts_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "invoice_debts_debtor_id_fkey" FOREIGN KEY ("debtor_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "invoice_debts_assigned_by_id_fkey" FOREIGN KEY ("assigned_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "invoice_debts_debtor_id_assigned_at_idx" ON "invoice_debts"("debtor_id", "assigned_at");
CREATE INDEX "invoice_debts_assigned_by_id_idx" ON "invoice_debts"("assigned_by_id");

ALTER TABLE "invoice_debts" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "invoice_debts" FROM PUBLIC, "anon", "authenticated";
