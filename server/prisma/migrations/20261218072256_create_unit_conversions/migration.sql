/*
  Warnings:

  - A unique constraint covering the columns `[company_id,id]` on the table `item_variants` will be added. If there are existing duplicate values, this will fail.

*/
-- CreateTable
CREATE TABLE "unit_conversions" (
    "id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "item_variant_id" TEXT NOT NULL,
    "from_unit" TEXT NOT NULL,
    "to_unit" TEXT NOT NULL,
    "factor" DECIMAL(24,12) NOT NULL,
    "effective_from" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "unit_conversions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "unit_conversions_company_id_item_variant_id_from_unit_to_un_key" ON "unit_conversions"("company_id", "item_variant_id", "from_unit", "to_unit", "effective_from");

-- CreateIndex
CREATE UNIQUE INDEX "item_variants_company_id_id_key" ON "item_variants"("company_id", "id");

-- AddForeignKey
ALTER TABLE "unit_conversions" ADD CONSTRAINT "unit_conversions_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "unit_conversions" ADD CONSTRAINT "unit_conversions_company_id_item_variant_id_fkey" FOREIGN KEY ("company_id", "item_variant_id") REFERENCES "item_variants"("company_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- Ensure conversion factors are positive and finite
ALTER TABLE "unit_conversions"
ADD CONSTRAINT "unit_conversions_positive_factor_check"
CHECK ("factor" > 0 AND "factor" <> 'NaN'::numeric);

-- Prevent conversion between identical units
ALTER TABLE "unit_conversions"
ADD CONSTRAINT "unit_conversions_different_units_check"
CHECK ("from_unit" <> "to_unit");

-- Allow only one active conversion per item and unit pair
CREATE UNIQUE INDEX "unit_conversions_one_active_key"
ON "unit_conversions" (
    "company_id",
    "item_variant_id",
    "from_unit",
    "to_unit"
)
WHERE "is_active" = true;