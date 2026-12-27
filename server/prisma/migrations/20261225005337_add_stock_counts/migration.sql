/*
  Warnings:

  - A unique constraint covering the columns `[company_id,id]` on the table `stock_movements` will be added. If there are existing duplicate values, this will fail.

*/
-- CreateTable
CREATE TABLE "stock_counts" (
    "id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "site_id" TEXT NOT NULL,
    "location_id" TEXT NOT NULL,
    "item_variant_id" TEXT NOT NULL,
    "actor_id" TEXT NOT NULL,
    "counted_quantity" DECIMAL(24,12) NOT NULL,
    "system_quantity" DECIMAL(24,12) NOT NULL,
    "difference" DECIMAL(24,12) NOT NULL,
    "unit" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "approved_by_id" TEXT,
    "approved_at" TIMESTAMP(3),
    "adjustment_movement_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_counts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "stock_counts_adjustment_movement_id_key" ON "stock_counts"("adjustment_movement_id");

-- CreateIndex
CREATE INDEX "stock_counts_company_id_site_id_status_idx" ON "stock_counts"("company_id", "site_id", "status");

-- CreateIndex
CREATE INDEX "stock_counts_company_id_item_variant_id_location_id_idx" ON "stock_counts"("company_id", "item_variant_id", "location_id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_counts_company_id_adjustment_movement_id_key" ON "stock_counts"("company_id", "adjustment_movement_id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_movements_company_id_id_key" ON "stock_movements"("company_id", "id");

-- AddForeignKey
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_company_id_site_id_fkey" FOREIGN KEY ("company_id", "site_id") REFERENCES "sites"("company_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_company_id_site_id_location_id_fkey" FOREIGN KEY ("company_id", "site_id", "location_id") REFERENCES "locations"("company_id", "site_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_company_id_item_variant_id_fkey" FOREIGN KEY ("company_id", "item_variant_id") REFERENCES "item_variants"("company_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_company_id_actor_id_fkey" FOREIGN KEY ("company_id", "actor_id") REFERENCES "staff"("company_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_company_id_approved_by_id_fkey" FOREIGN KEY ("company_id", "approved_by_id") REFERENCES "staff"("company_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_company_id_adjustment_movement_id_fkey" FOREIGN KEY ("company_id", "adjustment_movement_id") REFERENCES "stock_movements"("company_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
