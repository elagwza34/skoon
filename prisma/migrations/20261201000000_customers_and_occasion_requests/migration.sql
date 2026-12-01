CREATE TABLE "manual_customers" (
    "id" BIGSERIAL PRIMARY KEY,
    "name" VARCHAR(60) NOT NULL,
    "phone" VARCHAR(30) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX "manual_customers_phone_name_key" ON "manual_customers" ("phone", "name");

CREATE TABLE "occasion_requests" (
    "id" BIGSERIAL PRIMARY KEY,
    "name" VARCHAR(60) NOT NULL,
    "phone" VARCHAR(30) NOT NULL,
    "occasion" VARCHAR(60) NOT NULL,
    "scheduled_at" TIMESTAMP(0) NOT NULL,
    "guests" INTEGER NOT NULL CHECK ("guests" BETWEEN 1 AND 1000),
    "notes" VARCHAR(1000),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX "occasion_requests_phone_scheduled_at_occasion_key" ON "occasion_requests" ("phone", "scheduled_at", "occasion");
CREATE INDEX "occasion_requests_created_at_id_idx" ON "occasion_requests" ("created_at", "id");

ALTER TABLE "manual_customers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "occasion_requests" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "manual_customers", "occasion_requests" FROM PUBLIC, "anon", "authenticated";
