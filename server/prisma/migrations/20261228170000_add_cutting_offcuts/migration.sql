-- Cutting and offcuts are new records, not changes to historical ledger entries.
BEGIN;

ALTER TABLE "sites" ADD COLUMN "is_cutting_yard" BOOLEAN NOT NULL DEFAULT false;
CREATE TYPE "CuttingMaterial" AS ENUM ('TMT', 'PIPE');

CREATE TABLE "cutting_profiles" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "company_id" TEXT NOT NULL,
  "item_variant_id" TEXT NOT NULL,
  "material" "CuttingMaterial" NOT NULL,
  "full_length_m" DECIMAL(12,6) NOT NULL,
  "standard_kg_per_m" DECIMAL(12,6),
  "approval_reference" TEXT NOT NULL,
  "approved_by_id" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "cutting_profiles_length_check" CHECK (
    "full_length_m" > 0 AND "full_length_m" <> 'NaN'::numeric
  ),
  CONSTRAINT "cutting_profiles_weight_check" CHECK (
    ("standard_kg_per_m" IS NULL AND "material" = 'PIPE')
    OR ("standard_kg_per_m" IS NOT NULL AND "standard_kg_per_m" > 0 AND "standard_kg_per_m" <> 'NaN'::numeric)
  ),
  CONSTRAINT "cutting_profiles_approval_check" CHECK (length(trim("approval_reference")) > 0),
  CONSTRAINT "cutting_profiles_company_id_item_variant_id_fkey"
    FOREIGN KEY ("company_id", "item_variant_id") REFERENCES "item_variants"("company_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "cutting_profiles_company_id_approved_by_id_fkey"
    FOREIGN KEY ("company_id", "approved_by_id") REFERENCES "staff"("company_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "cutting_profiles_company_item_id_key" ON "cutting_profiles"("company_id","item_variant_id","id");
CREATE INDEX "cutting_profiles_lookup_idx" ON "cutting_profiles"("company_id","item_variant_id","created_at");

CREATE TABLE "cutting_operations" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "company_id" TEXT NOT NULL,
  "item_variant_id" TEXT NOT NULL,
  "profile_id" TEXT NOT NULL,
  "source_movement_id" TEXT NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "fingerprint" TEXT NOT NULL,
  "reference" TEXT NOT NULL,
  "cut_lengths_m" JSONB NOT NULL,
  "full_length_m" DECIMAL(12,6) NOT NULL,
  "issued_length_m" DECIMAL(12,6) NOT NULL,
  "remainder_length_m" DECIMAL(12,6) NOT NULL,
  "minimum_offcut_m" DECIMAL(12,6) NOT NULL,
  "full_weight_kg" DECIMAL(24,12),
  "issued_weight_kg" DECIMAL(24,12),
  "remainder_weight_kg" DECIMAL(24,12),
  "remainder_grade" "StockGrade",
  "remainder_note" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "cutting_operations_length_check" CHECK (
    "full_length_m" > 0 AND "full_length_m" <> 'NaN'::numeric
    AND "issued_length_m" > 0 AND "issued_length_m" <> 'NaN'::numeric
    AND "remainder_length_m" >= 0 AND "remainder_length_m" <> 'NaN'::numeric
    AND "minimum_offcut_m" > 0 AND "minimum_offcut_m" <> 'NaN'::numeric
    AND "issued_length_m" + "remainder_length_m" = "full_length_m"
  ),
  CONSTRAINT "cutting_operations_weight_check" CHECK (
    ("full_weight_kg" IS NULL AND "issued_weight_kg" IS NULL AND "remainder_weight_kg" IS NULL)
    OR ("full_weight_kg" IS NOT NULL AND "issued_weight_kg" IS NOT NULL AND "remainder_weight_kg" IS NOT NULL
        AND "full_weight_kg" > 0 AND "issued_weight_kg" > 0 AND "remainder_weight_kg" >= 0
        AND "full_weight_kg" <> 'NaN'::numeric AND "issued_weight_kg" <> 'NaN'::numeric AND "remainder_weight_kg" <> 'NaN'::numeric
        AND "full_weight_kg" = "issued_weight_kg" + "remainder_weight_kg")
  ),
  CONSTRAINT "cutting_operations_grade_check" CHECK (
    ("remainder_length_m" = 0 AND "remainder_grade" IS NULL)
    OR ("remainder_length_m" > 0 AND "remainder_grade" IS NOT NULL
        AND "remainder_grade" IN ('GOOD','SECONDS','SCRAP')
        AND ("remainder_length_m" >= "minimum_offcut_m" OR "remainder_grade" = 'SCRAP'))
  ),
  CONSTRAINT "cutting_operations_company_id_item_variant_id_profile_id_fkey"
    FOREIGN KEY ("company_id", "item_variant_id", "profile_id") REFERENCES "cutting_profiles"("company_id","item_variant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "cutting_operations_company_id_source_movement_id_fkey"
    FOREIGN KEY ("company_id", "source_movement_id") REFERENCES "stock_movements"("company_id","id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "cutting_operations_company_id_key" ON "cutting_operations"("company_id","id");
CREATE UNIQUE INDEX "cutting_operations_source_key" ON "cutting_operations"("company_id","source_movement_id");
CREATE UNIQUE INDEX "cutting_operations_idempotency_key" ON "cutting_operations"("company_id","idempotency_key");

CREATE TABLE "offcuts" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "company_id" TEXT NOT NULL,
  "cutting_operation_id" TEXT NOT NULL,
  "length_m" DECIMAL(12,6) NOT NULL,
  "standard_weight_kg" DECIMAL(24,12),
  "grade" "StockGrade" NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "offcuts_length_check" CHECK ("length_m" > 0 AND "length_m" <> 'NaN'::numeric),
  CONSTRAINT "offcuts_weight_check" CHECK (
    "standard_weight_kg" IS NULL OR ("standard_weight_kg" > 0 AND "standard_weight_kg" <> 'NaN'::numeric)
  ),
  CONSTRAINT "offcuts_grade_check" CHECK ("grade" IN ('GOOD','SECONDS','SCRAP')),
  CONSTRAINT "offcuts_company_id_cutting_operation_id_fkey"
    FOREIGN KEY ("company_id","cutting_operation_id") REFERENCES "cutting_operations"("company_id","id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "offcuts_company_id_key" ON "offcuts"("company_id","id");
CREATE UNIQUE INDEX "offcuts_cutting_operation_key" ON "offcuts"("company_id","cutting_operation_id");
CREATE INDEX "offcuts_search_idx" ON "offcuts"("company_id","grade","length_m");

CREATE TABLE "offcut_sales" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "company_id" TEXT NOT NULL,
  "offcut_id" TEXT NOT NULL,
  "actor_id" TEXT NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "reference" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "offcut_sales_company_id_offcut_id_fkey"
    FOREIGN KEY ("company_id","offcut_id") REFERENCES "offcuts"("company_id","id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "offcut_sales_company_id_actor_id_fkey"
    FOREIGN KEY ("company_id","actor_id") REFERENCES "staff"("company_id","id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "offcut_sales_offcut_key" ON "offcut_sales"("company_id","offcut_id");
CREATE UNIQUE INDEX "offcut_sales_idempotency_key" ON "offcut_sales"("company_id","idempotency_key");

CREATE TABLE "offcut_observations" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "sequence" SERIAL NOT NULL,
  "company_id" TEXT NOT NULL,
  "offcut_id" TEXT NOT NULL,
  "actor_id" TEXT NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "present" BOOLEAN NOT NULL,
  "note" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "offcut_observations_note_check" CHECK ("present" OR ("note" IS NOT NULL AND length(trim("note")) > 0)),
  CONSTRAINT "offcut_observations_company_id_offcut_id_fkey"
    FOREIGN KEY ("company_id","offcut_id") REFERENCES "offcuts"("company_id","id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "offcut_observations_company_id_actor_id_fkey"
    FOREIGN KEY ("company_id","actor_id") REFERENCES "staff"("company_id","id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "offcut_observations_sequence_key" ON "offcut_observations"("sequence");
CREATE UNIQUE INDEX "offcut_observations_idempotency_key" ON "offcut_observations"("company_id","idempotency_key");
CREATE INDEX "offcut_observations_lookup_idx" ON "offcut_observations"("company_id","offcut_id","created_at");

-- A cut must match its approved profile and a real full-piece withdrawal.
CREATE FUNCTION "validate_cutting_operation"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  p "cutting_profiles"%ROWTYPE;
  m "stock_movements"%ROWTYPE;
  expected_debit NUMERIC;
  cut_sum NUMERIC;
BEGIN
  SELECT * INTO p FROM "cutting_profiles" WHERE "company_id"=NEW."company_id" AND "id"=NEW."profile_id" AND "item_variant_id"=NEW."item_variant_id";
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing approved cutting profile' USING ERRCODE='23514'; END IF;
  SELECT * INTO m FROM "stock_movements" WHERE "company_id"=NEW."company_id" AND "id"=NEW."source_movement_id";
  IF NOT FOUND OR m."item_variant_id" <> NEW."item_variant_id" OR m."movement_type" <> 'ISSUE' OR m."grade" <> 'GOOD' OR m."base_quantity" >= 0 THEN
    RAISE EXCEPTION 'Cut requires one GOOD full-piece withdrawal' USING ERRCODE='23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "sites" WHERE "company_id"=NEW."company_id" AND "id"=m."site_id" AND "is_cutting_yard") THEN
    RAISE EXCEPTION 'Cutting requires an enabled yard' USING ERRCODE='23514';
  END IF;
  IF NEW."full_length_m" <> p."full_length_m" OR NEW."minimum_offcut_m" <> (CASE WHEN p."material" = 'TMT' THEN 1 ELSE 0.5 END) THEN
    RAISE EXCEPTION 'Cutting lengths do not match the approved profile' USING ERRCODE='23514';
  END IF;
  IF jsonb_typeof(NEW."cut_lengths_m") <> 'array' THEN
    RAISE EXCEPTION 'Cut lengths must be an array' USING ERRCODE='23514';
  END IF;
  IF jsonb_array_length(NEW."cut_lengths_m") NOT BETWEEN 1 AND 100
    OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(NEW."cut_lengths_m") AS e(value) WHERE value IS NULL OR value !~ '^[0-9]{1,6}(\.[0-9]{1,6})?$' OR CASE WHEN value ~ '^[0-9]{1,6}(\.[0-9]{1,6})?$' THEN value::numeric <= 0 ELSE true END) THEN
    RAISE EXCEPTION 'Invalid cut lengths' USING ERRCODE='23514';
  END IF;
  SELECT sum(value::numeric) INTO cut_sum FROM jsonb_array_elements_text(NEW."cut_lengths_m") AS e(value);
  IF cut_sum IS DISTINCT FROM NEW."issued_length_m" THEN
    RAISE EXCEPTION 'Cut lengths do not reconcile' USING ERRCODE='23514';
  END IF;
  IF NEW."full_weight_kg" IS DISTINCT FROM p."full_length_m" * p."standard_kg_per_m"
    OR NEW."issued_weight_kg" IS DISTINCT FROM NEW."issued_length_m" * p."standard_kg_per_m"
    OR NEW."remainder_weight_kg" IS DISTINCT FROM NEW."remainder_length_m" * p."standard_kg_per_m" THEN
    RAISE EXCEPTION 'Cut weight does not match approved standard weight per metre' USING ERRCODE='23514';
  END IF;
  expected_debit := CASE upper(trim(m."base_unit"))
    WHEN 'KG' THEN NEW."full_weight_kg"
    WHEN 'NOS' THEN 1 WHEN 'PCS' THEN 1
    WHEN 'M' THEN NEW."full_length_m" WHEN 'MTR' THEN NEW."full_length_m" WHEN 'RMT' THEN NEW."full_length_m"
    ELSE NULL END;
  IF expected_debit IS NULL OR m."base_quantity" <> -expected_debit THEN
    RAISE EXCEPTION 'Full-piece debit does not match approved cutting basis' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "cutting_operation_validate" BEFORE INSERT ON "cutting_operations"
FOR EACH ROW EXECUTE FUNCTION "validate_cutting_operation"();

CREATE FUNCTION "validate_offcut_record"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE c "cutting_operations"%ROWTYPE;
BEGIN
  SELECT * INTO c FROM "cutting_operations" WHERE "company_id"=NEW."company_id" AND "id"=NEW."cutting_operation_id";
  IF NOT FOUND OR c."remainder_length_m" <= 0 OR NEW."length_m" <> c."remainder_length_m"
    OR NEW."standard_weight_kg" IS DISTINCT FROM c."remainder_weight_kg"
    OR NEW."grade" IS DISTINCT FROM c."remainder_grade" THEN
    RAISE EXCEPTION 'Offcut does not match its original cutting record' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "offcut_record_validate" BEFORE INSERT ON "offcuts" FOR EACH ROW EXECUTE FUNCTION "validate_offcut_record"();

CREATE FUNCTION "validate_offcut_sale"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE present_at_count BOOLEAN;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "offcuts" WHERE "company_id"=NEW."company_id" AND "id"=NEW."offcut_id" AND "grade"='GOOD') THEN
    RAISE EXCEPTION 'Only GOOD offcuts can be sold' USING ERRCODE='23514';
  END IF;
  SELECT "present" INTO present_at_count FROM "offcut_observations"
    WHERE "company_id"=NEW."company_id" AND "offcut_id"=NEW."offcut_id"
    ORDER BY "sequence" DESC LIMIT 1;
  IF present_at_count IS FALSE THEN
    RAISE EXCEPTION 'Offcut reported missing in physical count' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "offcut_sale_validate" BEFORE INSERT ON "offcut_sales" FOR EACH ROW EXECUTE FUNCTION "validate_offcut_sale"();

-- Remainder creation is atomic with its cut, including writes made outside the API.
CREATE FUNCTION "validate_cut_remainder_exists"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."remainder_length_m" > 0 AND NOT EXISTS (
    SELECT 1 FROM "offcuts" WHERE "company_id"=NEW."company_id" AND "cutting_operation_id"=NEW."id"
  ) THEN
    RAISE EXCEPTION 'Every positive remainder requires an offcut record' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE CONSTRAINT TRIGGER "cutting_operation_remainder_required" AFTER INSERT ON "cutting_operations"
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "validate_cut_remainder_exists"();

-- Audit history is append-only. Corrections are new version/observation records.
CREATE FUNCTION "reject_cutting_history_mutation"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Cutting history is append-only' USING ERRCODE='55000';
END;
$$;
CREATE TRIGGER "cutting_profiles_append_only" BEFORE UPDATE OR DELETE OR TRUNCATE ON "cutting_profiles" FOR EACH STATEMENT EXECUTE FUNCTION "reject_cutting_history_mutation"();
CREATE TRIGGER "cutting_operations_append_only" BEFORE UPDATE OR DELETE OR TRUNCATE ON "cutting_operations" FOR EACH STATEMENT EXECUTE FUNCTION "reject_cutting_history_mutation"();
CREATE TRIGGER "offcuts_append_only" BEFORE UPDATE OR DELETE OR TRUNCATE ON "offcuts" FOR EACH STATEMENT EXECUTE FUNCTION "reject_cutting_history_mutation"();
CREATE TRIGGER "offcut_sales_append_only" BEFORE UPDATE OR DELETE OR TRUNCATE ON "offcut_sales" FOR EACH STATEMENT EXECUTE FUNCTION "reject_cutting_history_mutation"();
CREATE TRIGGER "offcut_observations_append_only" BEFORE UPDATE OR DELETE OR TRUNCATE ON "offcut_observations" FOR EACH STATEMENT EXECUTE FUNCTION "reject_cutting_history_mutation"();

COMMIT;
