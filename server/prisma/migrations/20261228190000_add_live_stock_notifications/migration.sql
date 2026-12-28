-- Notification is delivered by PostgreSQL only when the writing transaction
-- commits. No prices, balances, item names, or personal details travel over
-- this channel; the browser refetches an authenticated snapshot.
CREATE OR REPLACE FUNCTION notify_stockroom_movement_committed()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('stockroom_stock_changed',
    json_build_object('companyId', NEW.company_id, 'siteId', NEW.site_id)::text);
  RETURN NEW;
END;
$$;

CREATE TRIGGER stockroom_movement_committed
AFTER INSERT ON stock_movements
FOR EACH ROW EXECUTE FUNCTION notify_stockroom_movement_committed();

-- Sales and count observations also change the visible offcut stock without
-- inserting a second full-piece movement. Resolve their original yard.
CREATE OR REPLACE FUNCTION notify_stockroom_offcut_committed()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  yard_site_id text;
  cut_id text;
BEGIN
  IF TG_TABLE_NAME = 'offcuts' THEN
    cut_id := NEW.cutting_operation_id;
  ELSE
    SELECT cutting_operation_id INTO cut_id FROM offcuts
      WHERE company_id = NEW.company_id AND id = NEW.offcut_id;
  END IF;
  SELECT m.site_id INTO yard_site_id
  FROM cutting_operations c
  JOIN stock_movements m ON m.company_id = c.company_id AND m.id = c.source_movement_id
  WHERE c.company_id = NEW.company_id AND c.id = cut_id;
  IF yard_site_id IS NOT NULL THEN
    PERFORM pg_notify('stockroom_stock_changed',
      json_build_object('companyId', NEW.company_id, 'siteId', yard_site_id)::text);
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER stockroom_offcut_committed AFTER INSERT ON offcuts
FOR EACH ROW EXECUTE FUNCTION notify_stockroom_offcut_committed();
CREATE TRIGGER stockroom_offcut_sale_committed AFTER INSERT ON offcut_sales
FOR EACH ROW EXECUTE FUNCTION notify_stockroom_offcut_committed();
CREATE TRIGGER stockroom_offcut_observation_committed AFTER INSERT ON offcut_observations
FOR EACH ROW EXECUTE FUNCTION notify_stockroom_offcut_committed();
