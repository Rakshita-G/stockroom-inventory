-- Keep previous movements untouched; old RECEIVED rows retain null actuals.
ALTER TABLE "transfers"
  ADD COLUMN "truck_number" TEXT,
  ADD COLUMN "driver_name" TEXT,
  ADD COLUMN "loaded_by" TEXT,
  ADD COLUMN "weighbridge_slip" TEXT,
  ADD COLUMN "receipt_weight_evidence" TEXT,
  ADD COLUMN "requires_review" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "closed_by_id" TEXT,
  ADD COLUMN "closed_at" TIMESTAMP(3),
  ADD COLUMN "closure_note" TEXT,
  ADD CONSTRAINT "transfers_company_id_closed_by_id_fkey" FOREIGN KEY ("company_id","closed_by_id")
    REFERENCES "staff"("company_id","id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "transfer_lines"
  ADD COLUMN "dispatched_pieces" INTEGER,
  ADD COLUMN "dispatched_weight_kg" DECIMAL(24,12),
  ADD COLUMN "received_quantity" DECIMAL(24,12),
  ADD COLUMN "received_base_quantity" DECIMAL(24,12),
  ADD COLUMN "received_pieces" INTEGER,
  ADD COLUMN "received_weight_kg" DECIMAL(24,12),
  ADD COLUMN "shortage_reason" TEXT,
  ADD COLUMN "weight_review" BOOLEAN NOT NULL DEFAULT false,
  ADD CONSTRAINT "transfer_lines_actual_range_check" CHECK (
    ("received_quantity" IS NULL AND "received_base_quantity" IS NULL) OR
    ("received_quantity" IS NOT NULL AND "received_base_quantity" IS NOT NULL
      AND "received_quantity" BETWEEN 0 AND "quantity"
      AND "received_base_quantity" BETWEEN 0 AND "base_quantity")),
  ADD CONSTRAINT "transfer_lines_measurement_check" CHECK (
    ("dispatched_pieces" IS NULL OR "dispatched_pieces" > 0)
    AND ("dispatched_weight_kg" IS NULL OR "dispatched_weight_kg" > 0)
    AND ("received_pieces" IS NULL OR ("received_pieces" >= 0 AND "received_pieces" <= "dispatched_pieces"))
    AND ("received_weight_kg" IS NULL OR "received_weight_kg" >= 0));
