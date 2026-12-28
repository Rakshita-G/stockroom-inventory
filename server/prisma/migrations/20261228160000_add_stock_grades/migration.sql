-- New migration: add physical stock grades without rewriting any ledger entry.
-- Existing stock with no recorded grade remains visible as UNCLASSIFIED, never
-- as GOOD. Confirm its classification before it is made available for sale.
BEGIN;

CREATE TYPE "StockGrade" AS ENUM ('GOOD', 'SECONDS', 'SCRAP', 'UNCLASSIFIED');

ALTER TABLE "stock_movements"
  ADD COLUMN "grade" "StockGrade" NOT NULL DEFAULT 'UNCLASSIFIED';
ALTER TABLE "stock_movements" ALTER COLUMN "grade" SET DEFAULT 'GOOD';

ALTER TABLE "stock_counts"
  ADD COLUMN "grade" "StockGrade" NOT NULL DEFAULT 'UNCLASSIFIED';
ALTER TABLE "stock_counts" ALTER COLUMN "grade" SET DEFAULT 'GOOD';

ALTER TABLE "stock_movement_balances"
  ADD COLUMN "grade" "StockGrade" NOT NULL DEFAULT 'UNCLASSIFIED';
ALTER TABLE "stock_movement_balances" ALTER COLUMN "grade" SET DEFAULT 'GOOD';

ALTER TABLE "stock_movement_balances"
  DROP CONSTRAINT "stock_movement_balances_pkey",
  ADD CONSTRAINT "stock_movement_balances_pkey"
    PRIMARY KEY ("company_id", "item_variant_id", "site_id", "location_id", "base_unit", "grade"),
  ADD CONSTRAINT "stock_movement_balances_nonnegative_grade_check"
    CHECK ("quantity" >= 0 AND "quantity" <> 'NaN'::numeric);

CREATE INDEX "stock_movements_company_item_location_grade_idx"
  ON "stock_movements"("company_id", "item_variant_id", "location_id", "grade");

-- Keep the existing append-only and no-truncate triggers unchanged.
-- Replacing this function also makes the nonnegative balance grade-specific.
CREATE OR REPLACE FUNCTION "enforce_nonnegative_stock_balance"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  item_base_unit TEXT;
  approved_factor DECIMAL(24,12);
  resulting_balance DECIMAL(24,12);
BEGIN
  IF NEW."grade" = 'UNCLASSIFIED' THEN
    RAISE EXCEPTION 'New movement requires a confirmed stock grade'
      USING ERRCODE = '23514';
  END IF;

  -- No one-sided regrade entry is permitted until the paired approval
  -- workflow is implemented. Historical entries are not modified.
  IF NEW."movement_type" = 'REGRADE' THEN
    RAISE EXCEPTION 'Regrading requires the dedicated approval workflow'
      USING ERRCODE = '23514';
  END IF;

  IF NEW."movement_type" = 'ISSUE' AND NEW."grade" <> 'GOOD' THEN
    RAISE EXCEPTION 'Only GOOD stock can be issued as normal stock'
      USING ERRCODE = '23514';
  END IF;

  IF NEW."quantity" = 0 OR NEW."base_quantity" = 0
     OR NEW."quantity" = 'NaN'::numeric OR NEW."base_quantity" = 'NaN'::numeric
     OR NEW."conversion_factor" <= 0 OR NEW."conversion_factor" = 'NaN'::numeric THEN
    RAISE EXCEPTION 'Invalid stock movement quantity or conversion factor'
      USING ERRCODE = '23514';
  END IF;

  IF NEW."movement_type" IN ('RECEIPT', 'TRANSFER_RECEIPT', 'OPENING_STOCK')
     AND NEW."base_quantity" < 0 THEN
    RAISE EXCEPTION 'Inbound movement quantity must be positive'
      USING ERRCODE = '23514';
  END IF;

  IF NEW."movement_type" IN ('ISSUE', 'TRANSFER_DISPATCH', 'APPROVED_WRITE_OFF')
     AND NEW."base_quantity" > 0 THEN
    RAISE EXCEPTION 'Outbound movement quantity must be negative'
      USING ERRCODE = '23514';
  END IF;

  SELECT "base_unit"
    INTO item_base_unit
  FROM "item_variants"
  WHERE "company_id" = NEW."company_id"
    AND "id" = NEW."item_variant_id";

  IF NOT FOUND OR upper(trim(item_base_unit)) <> upper(trim(NEW."base_unit")) THEN
    RAISE EXCEPTION 'Movement base unit does not match the item base unit'
      USING ERRCODE = '23514';
  END IF;

  IF NEW."unit_conversion_id" IS NULL THEN
    IF upper(trim(NEW."unit")) <> upper(trim(NEW."base_unit"))
       OR NEW."conversion_factor" <> 1
       OR NEW."base_quantity" <> NEW."quantity" THEN
      RAISE EXCEPTION 'A non-base unit requires an approved conversion'
        USING ERRCODE = '23514';
    END IF;
  ELSE
    SELECT "factor"
      INTO approved_factor
    FROM "unit_conversions"
    WHERE "id" = NEW."unit_conversion_id"
      AND "company_id" = NEW."company_id"
      AND "item_variant_id" = NEW."item_variant_id"
      AND "is_active" = true
      AND "effective_from" <= NEW."created_at"
      AND upper(trim("from_unit")) = upper(trim(NEW."unit"))
      AND upper(trim("to_unit")) = upper(trim(NEW."base_unit"));

    IF NOT FOUND
       OR approved_factor <> NEW."conversion_factor"
       OR round(NEW."quantity" * approved_factor, 12) <> NEW."base_quantity" THEN
      RAISE EXCEPTION 'Movement unit conversion is invalid'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  -- A debit must consume an existing balance of the SAME grade.
  -- In particular, a debit cannot create a negative new bucket.
  IF NEW."base_quantity" < 0 THEN
    UPDATE "stock_movement_balances"
    SET "quantity" = "quantity" + NEW."base_quantity"
    WHERE "company_id" = NEW."company_id"
      AND "item_variant_id" = NEW."item_variant_id"
      AND "site_id" = NEW."site_id"
      AND "location_id" = NEW."location_id"
      AND "base_unit" = NEW."base_unit"
      AND "grade" = NEW."grade"
      AND "quantity" + NEW."base_quantity" >= 0
    RETURNING "quantity" INTO resulting_balance;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Insufficient available stock for this grade'
        USING ERRCODE = '23514';
    END IF;
  ELSE
    INSERT INTO "stock_movement_balances" (
      "company_id", "item_variant_id", "site_id", "location_id", "base_unit", "grade", "quantity"
    ) VALUES (
      NEW."company_id", NEW."item_variant_id", NEW."site_id", NEW."location_id",
      NEW."base_unit", NEW."grade", NEW."base_quantity"
    )
    ON CONFLICT ("company_id", "item_variant_id", "site_id", "location_id", "base_unit", "grade")
    DO UPDATE SET "quantity" = "stock_movement_balances"."quantity" + EXCLUDED."quantity"
    RETURNING "quantity" INTO resulting_balance;
  END IF;

  RETURN NEW;
END;
$$;

COMMIT;
