-- Retain both the entered quantity and its normalized base-unit quantity.
ALTER TABLE "staff" ADD COLUMN "password_hash" TEXT;

ALTER TABLE "stock_movements"
  ADD COLUMN "base_quantity" DECIMAL(24,12),
  ADD COLUMN "base_unit" TEXT,
  ADD COLUMN "conversion_factor" DECIMAL(24,12),
  ADD COLUMN "unit_conversion_id" TEXT,
  ADD COLUMN "idempotency_key" TEXT;

-- Existing base-unit movements can be copied directly.
UPDATE "stock_movements" AS movement
SET "base_quantity" = movement."quantity",
    "base_unit" = item."base_unit",
    "conversion_factor" = 1
FROM "item_variants" AS item
WHERE item."company_id" = movement."company_id"
  AND item."id" = movement."item_variant_id"
  AND lower(trim(movement."unit")) = lower(trim(item."base_unit"));

-- Existing alternate-unit movements use the latest active conversion that was
-- effective when the movement was recorded.
WITH conversion_matches AS (
  SELECT
    movement."id" AS movement_id,
    conversion."id" AS conversion_id,
    conversion."factor",
    conversion."to_unit",
    row_number() OVER (
      PARTITION BY movement."id"
      ORDER BY conversion."effective_from" DESC, conversion."id"
    ) AS match_number
  FROM "stock_movements" AS movement
  JOIN "item_variants" AS item
    ON item."company_id" = movement."company_id"
   AND item."id" = movement."item_variant_id"
  JOIN "unit_conversions" AS conversion
    ON conversion."company_id" = movement."company_id"
   AND conversion."item_variant_id" = movement."item_variant_id"
   AND lower(trim(conversion."from_unit")) = lower(trim(movement."unit"))
   AND lower(trim(conversion."to_unit")) = lower(trim(item."base_unit"))
   AND conversion."is_active" = true
   AND conversion."effective_from" <= movement."created_at"
  WHERE movement."base_quantity" IS NULL
)
UPDATE "stock_movements" AS movement
SET "base_quantity" = movement."quantity" * match."factor",
    "base_unit" = match."to_unit",
    "conversion_factor" = match."factor",
    "unit_conversion_id" = match."conversion_id"
FROM conversion_matches AS match
WHERE match.match_number = 1
  AND movement."id" = match.movement_id;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "stock_movements"
    WHERE "base_quantity" IS NULL OR "base_unit" IS NULL
  ) THEN
    RAISE EXCEPTION 'Cannot normalize existing stock movements. Add an active item unit conversion or correct the movement unit before applying this migration.';
  END IF;
END $$;

ALTER TABLE "stock_movements"
  ALTER COLUMN "base_quantity" SET NOT NULL,
  ALTER COLUMN "base_unit" SET NOT NULL,
  ALTER COLUMN "conversion_factor" SET NOT NULL,
  ADD CONSTRAINT "stock_movements_movement_type_check"
    CHECK ("movement_type" IN (
      'RECEIPT', 'ISSUE', 'TRANSFER_DISPATCH', 'TRANSFER_RECEIPT',
      'COUNT_ADJUSTMENT', 'ADJUSTMENT', 'REGRADE', 'APPROVED_WRITE_OFF',
      'OPENING_STOCK'
    ));

CREATE UNIQUE INDEX "stock_movements_company_id_idempotency_key_key"
  ON "stock_movements"("company_id", "idempotency_key");

CREATE UNIQUE INDEX "unit_conversions_company_id_item_variant_id_id_key"
  ON "unit_conversions"("company_id", "item_variant_id", "id");

-- Maintain a transactionally locked balance row for every stock bucket. The
-- conditional upsert remains correct when concurrent inserts race at READ COMMITTED.
CREATE TABLE "stock_movement_balances" (
  "company_id" TEXT NOT NULL,
  "item_variant_id" TEXT NOT NULL,
  "site_id" TEXT NOT NULL,
  "location_id" TEXT NOT NULL,
  "base_unit" TEXT NOT NULL,
  "quantity" DECIMAL(24,12) NOT NULL,
  PRIMARY KEY ("company_id", "item_variant_id", "site_id", "location_id", "base_unit")
);

INSERT INTO "stock_movement_balances" (
  "company_id", "item_variant_id", "site_id", "location_id", "base_unit", "quantity"
)
SELECT "company_id", "item_variant_id", "site_id", "location_id", "base_unit", SUM("base_quantity")
FROM "stock_movements"
GROUP BY "company_id", "item_variant_id", "site_id", "location_id", "base_unit";

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "stock_movement_balances" WHERE "quantity" < 0) THEN
    RAISE EXCEPTION 'Cannot enforce nonnegative stock because existing ledger balances are negative.';
  END IF;
END $$;

ALTER TABLE "stock_movements"
  ADD CONSTRAINT "stock_movements_company_item_conversion_fkey"
  FOREIGN KEY ("company_id", "item_variant_id", "unit_conversion_id")
  REFERENCES "unit_conversions"("company_id", "item_variant_id", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

-- Reject updates and deletes even when an application route is bypassed.
CREATE OR REPLACE FUNCTION "reject_stock_movement_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'stock_movements is append-only'
    USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER "stock_movements_append_only"
BEFORE UPDATE OR DELETE ON "stock_movements"
FOR EACH ROW EXECUTE FUNCTION "reject_stock_movement_mutation"();

CREATE TRIGGER "stock_movements_no_truncate"
BEFORE TRUNCATE ON "stock_movements"
FOR EACH STATEMENT EXECUTE FUNCTION "reject_stock_movement_mutation"();

-- Serialize balance checks for the same company, item, site, location and unit.
-- The trigger protects concurrent requests and writes made outside the API.
CREATE OR REPLACE FUNCTION "enforce_nonnegative_stock_balance"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  item_base_unit TEXT;
  approved_factor DECIMAL(24,12);
  resulting_balance DECIMAL(24,12);
BEGIN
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

  INSERT INTO "stock_movement_balances" (
    "company_id", "item_variant_id", "site_id", "location_id", "base_unit", "quantity"
  ) VALUES (
    NEW."company_id", NEW."item_variant_id", NEW."site_id", NEW."location_id",
    NEW."base_unit", NEW."base_quantity"
  )
  ON CONFLICT ("company_id", "item_variant_id", "site_id", "location_id", "base_unit")
  DO UPDATE SET "quantity" = "stock_movement_balances"."quantity" + EXCLUDED."quantity"
  WHERE "stock_movement_balances"."quantity" + EXCLUDED."quantity" >= 0
  RETURNING "quantity" INTO resulting_balance;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Insufficient available stock'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "stock_movements_nonnegative_balance"
BEFORE INSERT ON "stock_movements"
FOR EACH ROW EXECUTE FUNCTION "enforce_nonnegative_stock_balance"();
