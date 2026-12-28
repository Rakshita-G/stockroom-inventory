BEGIN;

CREATE TABLE "regrade_cost_evidence" (
  "id" TEXT PRIMARY KEY, "company_id" TEXT NOT NULL,
  "site_id" TEXT NOT NULL, "location_id" TEXT NOT NULL,
  "item_variant_id" TEXT NOT NULL, "recorded_by_id" TEXT NOT NULL,
  "base_unit" TEXT NOT NULL, "unit_cost" DECIMAL(18,6) NOT NULL,
  "verified_quantity" DECIMAL(24,12) NOT NULL, "source_reference" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "regrade_cost_company_id_key" UNIQUE ("company_id","id"),
  CONSTRAINT "regrade_cost_source_key" UNIQUE ("company_id","item_variant_id","site_id","location_id","source_reference"),
  FOREIGN KEY ("company_id","site_id","location_id") REFERENCES "locations"("company_id","site_id","id") ON DELETE RESTRICT ON UPDATE CASCADE,
  FOREIGN KEY ("company_id","item_variant_id") REFERENCES "item_variants"("company_id","id") ON DELETE RESTRICT ON UPDATE CASCADE,
  FOREIGN KEY ("company_id","recorded_by_id") REFERENCES "staff"("company_id","id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CHECK ("unit_cost">0 AND "unit_cost"<>'NaN'::numeric AND "verified_quantity">0 AND "verified_quantity"<>'NaN'::numeric AND length(trim("source_reference"))>0)
);
CREATE TABLE "regrade_requests" (
  "id" TEXT PRIMARY KEY, "company_id" TEXT NOT NULL,
  "cost_evidence_id" TEXT NOT NULL, "requester_id" TEXT NOT NULL,
  "quantity" DECIMAL(24,12) NOT NULL, "target_grade" "StockGrade" NOT NULL,
  "reason" TEXT NOT NULL, "note" TEXT, "original_cost" DECIMAL(42,18) NOT NULL,
  "requires_admin_approval" BOOLEAN NOT NULL, "idempotency_key" TEXT NOT NULL,
  "fingerprint" TEXT NOT NULL, "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "regrade_requests_company_id_key" UNIQUE ("company_id","id"),
  CONSTRAINT "regrade_requests_idempotency_key" UNIQUE ("company_id","idempotency_key"),
  FOREIGN KEY ("company_id","cost_evidence_id") REFERENCES "regrade_cost_evidence"("company_id","id") ON DELETE RESTRICT ON UPDATE CASCADE,
  FOREIGN KEY ("company_id","requester_id") REFERENCES "staff"("company_id","id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CHECK ("quantity">0 AND "quantity"<>'NaN'::numeric AND "target_grade" IN ('SECONDS','SCRAP')),
  CHECK ("reason" IN ('BREAKAGE','WASTAGE_IN_CUTTING','MISCOUNT','FOUND','SAMPLE','THEFT_SUSPECTED','OTHER')
    AND ("reason"<>'OTHER' OR length(trim(coalesce("note",'')))>0))
);
CREATE TABLE "regrade_postings" (
  "id" TEXT PRIMARY KEY, "company_id" TEXT NOT NULL, "request_id" TEXT NOT NULL,
  "approved_by_id" TEXT NOT NULL, "approval_mode" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "regrade_postings_request_key" UNIQUE ("company_id","request_id"),
  FOREIGN KEY ("company_id","request_id") REFERENCES "regrade_requests"("company_id","id") ON DELETE RESTRICT ON UPDATE CASCADE,
  FOREIGN KEY ("company_id","approved_by_id") REFERENCES "staff"("company_id","id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CHECK ("approval_mode" IN ('ADMIN','SUPERVISOR'))
);
ALTER TABLE "stock_movements" ADD COLUMN "regrade_request_id" TEXT;
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_regrade_request_fkey"
  FOREIGN KEY ("company_id","regrade_request_id") REFERENCES "regrade_requests"("company_id","id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE UNIQUE INDEX "stock_movements_regrade_grade_key" ON "stock_movements"("company_id","regrade_request_id","grade");

-- Database role and site checks also apply when the API is bypassed.
CREATE FUNCTION regrade_actor_role(c TEXT, a TEXT, s TEXT) RETURNS TEXT LANGUAGE sql STABLE AS $$
  SELECT lower(trim(r.name)) FROM staff f
  JOIN staff_roles r ON r.company_id=f.company_id AND r.id=f.role_id
  JOIN staff_sites x ON x.company_id=f.company_id AND x.staff_id=f.id AND x.site_id=s
  WHERE f.company_id=c AND f.id=a AND f.is_active
$$;
CREATE FUNCTION validate_regrade_cost() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF coalesce(regrade_actor_role(NEW.company_id,NEW.recorded_by_id,NEW.site_id),'') NOT IN ('admin','administrator')
  OR NOT EXISTS (SELECT 1 FROM item_variants i WHERE i.company_id=NEW.company_id
      AND i.id=NEW.item_variant_id AND i.is_active AND i.base_unit=NEW.base_unit) THEN
    RAISE EXCEPTION 'Regrade requires administrator-verified receipt cost and exact base unit' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER regrade_cost_validate BEFORE INSERT ON regrade_cost_evidence FOR EACH ROW EXECUTE FUNCTION validate_regrade_cost();

CREATE FUNCTION validate_regrade_request() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE e regrade_cost_evidence%ROWTYPE; high BOOLEAN;
BEGIN
  SELECT * INTO e FROM regrade_cost_evidence WHERE company_id=NEW.company_id AND id=NEW.cost_evidence_id;
  IF NOT FOUND OR regrade_actor_role(NEW.company_id,NEW.requester_id,e.site_id) IS NULL
    OR NEW.quantity>e.verified_quantity OR NEW.original_cost<>NEW.quantity*e.unit_cost THEN
    RAISE EXCEPTION 'Invalid regrade request or cost evidence' USING ERRCODE='23514';
  END IF;
  high := (upper(trim(e.base_unit))='BOX' AND NEW.quantity>20)
      OR (upper(trim(e.base_unit))='KG' AND NEW.quantity>100)
      OR upper(trim(e.base_unit)) NOT IN ('BOX','KG') OR NEW.original_cost>10000;
  IF NEW.requires_admin_approval<>high THEN
    RAISE EXCEPTION 'Incorrect regrade approval requirement' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER regrade_requests_validate BEFORE INSERT ON regrade_requests FOR EACH ROW EXECUTE FUNCTION validate_regrade_request();

CREATE FUNCTION validate_regrade_posting() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r regrade_requests%ROWTYPE; e regrade_cost_evidence%ROWTYPE; actor_role TEXT; consumed NUMERIC; legs INT;
BEGIN
  SELECT * INTO r FROM regrade_requests WHERE company_id=NEW.company_id AND id=NEW.request_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Regrade request missing' USING ERRCODE='23514'; END IF;
  SELECT * INTO e FROM regrade_cost_evidence WHERE company_id=r.company_id AND id=r.cost_evidence_id FOR UPDATE;
  actor_role := coalesce(regrade_actor_role(NEW.company_id,NEW.approved_by_id,e.site_id),'');
  IF NOT ((NEW.approval_mode='ADMIN' AND actor_role IN ('admin','administrator'))
      OR (NEW.approval_mode='SUPERVISOR' AND NOT r.requires_admin_approval
           AND actor_role IN ('yard supervisor','showroom manager') AND NEW.approved_by_id=r.requester_id)) THEN
    RAISE EXCEPTION 'Regrade approval requires an authorized role' USING ERRCODE='23514';
  END IF;
  SELECT count(*) INTO legs FROM stock_movements m WHERE m.company_id=r.company_id
    AND m.regrade_request_id=r.id AND m.actor_id=NEW.approved_by_id;
  IF legs<>2 THEN RAISE EXCEPTION 'Regrade requires both matching ledger movements' USING ERRCODE='23514'; END IF;
  SELECT coalesce(sum(q.quantity),0) INTO consumed FROM regrade_postings p
    JOIN regrade_requests q ON q.company_id=p.company_id AND q.id=p.request_id
    WHERE q.company_id=r.company_id AND q.cost_evidence_id=e.id;
  IF consumed+r.quantity>e.verified_quantity THEN
    RAISE EXCEPTION 'Regrade exceeds verified cost evidence quantity' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER regrade_posting_validate BEFORE INSERT ON regrade_postings FOR EACH ROW EXECUTE FUNCTION validate_regrade_posting();

-- A ledger entry cannot commit unless the companion entry and approval exist.
CREATE FUNCTION require_regrade_posting() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM regrade_postings p WHERE p.company_id=NEW.company_id
      AND p.request_id=NEW.regrade_request_id AND p.approved_by_id=NEW.actor_id) THEN
    RAISE EXCEPTION 'Regrade requires a completed paired approval' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER stock_movements_regrade_complete
AFTER INSERT ON stock_movements DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW WHEN (NEW.movement_type='REGRADE') EXECUTE FUNCTION require_regrade_posting();

CREATE TRIGGER regrade_cost_append_only BEFORE UPDATE OR DELETE ON regrade_cost_evidence FOR EACH ROW EXECUTE FUNCTION reject_stock_movement_mutation();
CREATE TRIGGER regrade_requests_append_only BEFORE UPDATE OR DELETE ON regrade_requests FOR EACH ROW EXECUTE FUNCTION reject_stock_movement_mutation();
CREATE TRIGGER regrade_postings_append_only BEFORE UPDATE OR DELETE ON regrade_postings FOR EACH ROW EXECUTE FUNCTION reject_stock_movement_mutation();
CREATE TRIGGER regrade_cost_no_truncate BEFORE TRUNCATE ON regrade_cost_evidence FOR EACH STATEMENT EXECUTE FUNCTION reject_stock_movement_mutation();
CREATE TRIGGER regrade_requests_no_truncate BEFORE TRUNCATE ON regrade_requests FOR EACH STATEMENT EXECUTE FUNCTION reject_stock_movement_mutation();
CREATE TRIGGER regrade_postings_no_truncate BEFORE TRUNCATE ON regrade_postings FOR EACH STATEMENT EXECUTE FUNCTION reject_stock_movement_mutation();

CREATE OR REPLACE FUNCTION "enforce_nonnegative_stock_balance"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  item_base_unit TEXT;
  approved_factor DECIMAL(24,12);
  resulting_balance DECIMAL(24,12);
  request_row regrade_requests%ROWTYPE;
  evidence_row regrade_cost_evidence%ROWTYPE;
BEGIN
  IF NEW."grade" = 'UNCLASSIFIED' THEN
    RAISE EXCEPTION 'New movement requires a confirmed stock grade'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.movement_type='REGRADE' THEN
    SELECT * INTO request_row FROM regrade_requests WHERE company_id=NEW.company_id AND id=NEW.regrade_request_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Regrade request missing' USING ERRCODE='23514'; END IF;
    SELECT * INTO evidence_row FROM regrade_cost_evidence WHERE company_id=NEW.company_id AND id=request_row.cost_evidence_id;
    IF NEW.site_id<>evidence_row.site_id OR NEW.location_id<>evidence_row.location_id
       OR NEW.item_variant_id<>evidence_row.item_variant_id OR NEW.base_unit<>evidence_row.base_unit
       OR NEW.unit<>evidence_row.base_unit OR NEW.unit_conversion_id IS NOT NULL
       OR NEW.conversion_factor<>1 OR NEW.quantity<>NEW.base_quantity
       OR NOT ((NEW.grade='GOOD' AND NEW.base_quantity=-request_row.quantity)
           OR (NEW.grade=request_row.target_grade AND NEW.base_quantity=request_row.quantity)) THEN
      RAISE EXCEPTION 'Regrade ledger leg does not match request' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.regrade_request_id IS NOT NULL THEN
    RAISE EXCEPTION 'Only regrade movements may reference a regrade request' USING ERRCODE='23514';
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
