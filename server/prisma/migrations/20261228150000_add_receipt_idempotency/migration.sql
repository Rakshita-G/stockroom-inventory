ALTER TABLE "purchase_receipts"
  ADD COLUMN "idempotency_key" TEXT;

CREATE UNIQUE INDEX "purchase_receipts_company_id_idempotency_key_key"
  ON "purchase_receipts"("company_id", "idempotency_key");
