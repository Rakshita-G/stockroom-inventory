/*
  Warnings:

  - A unique constraint covering the columns `[company_id,site_id,id]` on the table `locations` will be added. If there are existing duplicate values, this will fail.

*/
-- CreateTable
CREATE TABLE "stock_movements" (
    "id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "site_id" TEXT NOT NULL,
    "location_id" TEXT NOT NULL,
    "item_variant_id" TEXT NOT NULL,
    "actor_id" TEXT NOT NULL,
    "movement_type" TEXT NOT NULL,
    "quantity" DECIMAL(24,12) NOT NULL,
    "unit" TEXT NOT NULL,
    "reference" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_movements_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "stock_movements_company_id_item_variant_id_site_id_location_idx" ON "stock_movements"("company_id", "item_variant_id", "site_id", "location_id");

-- CreateIndex
CREATE INDEX "stock_movements_company_id_site_id_location_id_created_at_idx" ON "stock_movements"("company_id", "site_id", "location_id", "created_at");

-- CreateIndex
CREATE INDEX "stock_movements_company_id_actor_id_idx" ON "stock_movements"("company_id", "actor_id");

-- CreateIndex
CREATE UNIQUE INDEX "locations_company_id_site_id_id_key" ON "locations"("company_id", "site_id", "id");

-- AddForeignKey
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_company_id_site_id_fkey" FOREIGN KEY ("company_id", "site_id") REFERENCES "sites"("company_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_company_id_site_id_location_id_fkey" FOREIGN KEY ("company_id", "site_id", "location_id") REFERENCES "locations"("company_id", "site_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_company_id_item_variant_id_fkey" FOREIGN KEY ("company_id", "item_variant_id") REFERENCES "item_variants"("company_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_company_id_actor_id_fkey" FOREIGN KEY ("company_id", "actor_id") REFERENCES "staff"("company_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
