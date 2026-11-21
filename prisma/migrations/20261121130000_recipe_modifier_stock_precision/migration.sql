ALTER TABLE "inventory_items" ALTER COLUMN "current_stock" TYPE DECIMAL(11,3);
ALTER TABLE "inventory_transactions"
  ALTER COLUMN "quantity" TYPE DECIMAL(11,3),
  ALTER COLUMN "quantity_after" TYPE DECIMAL(11,3);
ALTER TABLE "recipe_items" ALTER COLUMN "quantity" TYPE DECIMAL(11,3);

CREATE TABLE "modifier_inventory_mappings" (
  "option_id" BIGINT NOT NULL,
  "inventory_item_id" BIGINT NOT NULL,
  "quantity" DECIMAL(11,3) NOT NULL CHECK ("quantity" > 0),
  CONSTRAINT "modifier_inventory_mappings_pkey" PRIMARY KEY ("option_id", "inventory_item_id"),
  CONSTRAINT "modifier_inventory_mappings_option_id_fkey" FOREIGN KEY ("option_id") REFERENCES "product_option_values"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "modifier_inventory_mappings_inventory_item_id_fkey" FOREIGN KEY ("inventory_item_id") REFERENCES "inventory_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "modifier_inventory_mappings_inventory_item_id_idx" ON "modifier_inventory_mappings"("inventory_item_id");
ALTER TABLE "modifier_inventory_mappings" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "modifier_inventory_mappings" FROM PUBLIC, "anon", "authenticated";
