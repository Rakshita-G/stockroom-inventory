CREATE TYPE "TransferStatus" AS ENUM ('DRAFT', 'DISPATCHED', 'RECEIVED');

CREATE TABLE "transfers" (
  "id" TEXT NOT NULL,
  "company_id" TEXT NOT NULL,
  "origin_site_id" TEXT NOT NULL,
  "origin_location_id" TEXT NOT NULL,
  "destination_site_id" TEXT NOT NULL,
  "destination_location_id" TEXT NOT NULL,
  "created_by_id" TEXT NOT NULL,
  "dispatched_by_id" TEXT,
  "received_by_id" TEXT,
  "status" "TransferStatus" NOT NULL DEFAULT 'DRAFT',
  "reference" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "dispatched_at" TIMESTAMP(3),
  "received_at" TIMESTAMP(3),

  CONSTRAINT "transfers_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "transfers_company_id_id_key" UNIQUE ("company_id", "id"),
  CONSTRAINT "transfers_company_id_fkey" FOREIGN KEY ("company_id")
    REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "transfers_company_id_origin_site_id_fkey" FOREIGN KEY ("company_id", "origin_site_id")
    REFERENCES "sites"("company_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "transfers_company_id_destination_site_id_fkey" FOREIGN KEY ("company_id", "destination_site_id")
    REFERENCES "sites"("company_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "transfers_company_id_origin_site_id_origin_location_id_fkey" FOREIGN KEY ("company_id", "origin_site_id", "origin_location_id")
    REFERENCES "locations"("company_id", "site_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "transfers_company_id_destination_site_id_destination_location_id_fkey" FOREIGN KEY ("company_id", "destination_site_id", "destination_location_id")
    REFERENCES "locations"("company_id", "site_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "transfers_company_id_created_by_id_fkey" FOREIGN KEY ("company_id", "created_by_id")
    REFERENCES "staff"("company_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "transfers_company_id_dispatched_by_id_fkey" FOREIGN KEY ("company_id", "dispatched_by_id")
    REFERENCES "staff"("company_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "transfers_company_id_received_by_id_fkey" FOREIGN KEY ("company_id", "received_by_id")
    REFERENCES "staff"("company_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "transfers_company_id_status_created_at_idx" ON "transfers"("company_id", "status", "created_at");
CREATE INDEX "transfers_company_id_origin_site_id_status_idx" ON "transfers"("company_id", "origin_site_id", "status");
CREATE INDEX "transfers_company_id_destination_site_id_status_idx" ON "transfers"("company_id", "destination_site_id", "status");

CREATE TABLE "transfer_lines" (
  "id" TEXT NOT NULL,
  "company_id" TEXT NOT NULL,
  "transfer_id" TEXT NOT NULL,
  "item_variant_id" TEXT NOT NULL,
  "grade" "StockGrade" NOT NULL DEFAULT 'GOOD',
  "quantity" DECIMAL(24,12) NOT NULL,
  "unit" TEXT NOT NULL,
  "base_quantity" DECIMAL(24,12) NOT NULL,
  "base_unit" TEXT NOT NULL,
  "conversion_factor" DECIMAL(24,12) NOT NULL,
  "unit_conversion_id" TEXT,

  CONSTRAINT "transfer_lines_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "transfer_lines_company_id_id_key" UNIQUE ("company_id", "id"),
  CONSTRAINT "transfer_lines_company_transfer_item_grade_key" UNIQUE ("company_id", "transfer_id", "item_variant_id", "grade"),
  CONSTRAINT "transfer_lines_quantity_positive_check" CHECK ("quantity" > 0 AND "base_quantity" > 0 AND "conversion_factor" > 0),
  CONSTRAINT "transfer_lines_company_id_transfer_id_fkey" FOREIGN KEY ("company_id", "transfer_id")
    REFERENCES "transfers"("company_id", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "transfer_lines_company_id_item_variant_id_fkey" FOREIGN KEY ("company_id", "item_variant_id")
    REFERENCES "item_variants"("company_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "transfer_lines_company_item_conversion_fkey" FOREIGN KEY ("company_id", "item_variant_id", "unit_conversion_id")
    REFERENCES "unit_conversions"("company_id", "item_variant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "transfer_lines_company_id_item_variant_id_grade_idx"
  ON "transfer_lines"("company_id", "item_variant_id", "grade");
