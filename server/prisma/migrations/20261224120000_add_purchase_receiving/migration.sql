-- CreateTable
CREATE TABLE "purchase_orders" (
    "id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "site_id" TEXT NOT NULL,
    "order_number" TEXT NOT NULL,
    "supplier_name" TEXT,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "purchase_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_order_lines" (
    "id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "purchase_order_id" TEXT NOT NULL,
    "item_variant_id" TEXT NOT NULL,
    "ordered_quantity" DECIMAL(24,12) NOT NULL,
    "received_quantity" DECIMAL(24,12) NOT NULL DEFAULT 0,
    "unit" TEXT NOT NULL,
    CONSTRAINT "purchase_order_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_receipts" (
    "id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "purchase_order_id" TEXT NOT NULL,
    "actor_id" TEXT NOT NULL,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reference" TEXT,
    CONSTRAINT "purchase_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_receipt_lines" (
    "id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "purchase_order_id" TEXT NOT NULL,
    "receipt_id" TEXT NOT NULL,
    "purchase_order_line_id" TEXT NOT NULL,
    "site_id" TEXT NOT NULL,
    "location_id" TEXT NOT NULL,
    "stock_movement_id" TEXT NOT NULL,
    "quantity" DECIMAL(24,12) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "purchase_receipt_lines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "purchase_orders_company_id_id_key" ON "purchase_orders"("company_id", "id");
CREATE UNIQUE INDEX "purchase_orders_company_id_order_number_key" ON "purchase_orders"("company_id", "order_number");
CREATE INDEX "purchase_orders_company_id_site_id_status_idx" ON "purchase_orders"("company_id", "site_id", "status");
CREATE UNIQUE INDEX "purchase_order_lines_company_id_purchase_order_id_id_key" ON "purchase_order_lines"("company_id", "purchase_order_id", "id");
CREATE INDEX "purchase_order_lines_company_id_purchase_order_id_idx" ON "purchase_order_lines"("company_id", "purchase_order_id");
CREATE UNIQUE INDEX "purchase_receipts_company_id_purchase_order_id_id_key" ON "purchase_receipts"("company_id", "purchase_order_id", "id");
CREATE INDEX "purchase_receipts_company_id_purchase_order_id_received_at_idx" ON "purchase_receipts"("company_id", "purchase_order_id", "received_at");
CREATE UNIQUE INDEX "purchase_receipt_lines_stock_movement_id_key" ON "purchase_receipt_lines"("stock_movement_id");
CREATE INDEX "purchase_receipt_lines_company_id_purchase_order_id_receipt_id_idx" ON "purchase_receipt_lines"("company_id", "purchase_order_id", "receipt_id");

-- AddForeignKey
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_company_id_site_id_fkey" FOREIGN KEY ("company_id", "site_id") REFERENCES "sites"("company_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_company_id_purchase_order_id_fkey" FOREIGN KEY ("company_id", "purchase_order_id") REFERENCES "purchase_orders"("company_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_company_id_item_variant_id_fkey" FOREIGN KEY ("company_id", "item_variant_id") REFERENCES "item_variants"("company_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "purchase_receipts" ADD CONSTRAINT "purchase_receipts_company_id_purchase_order_id_fkey" FOREIGN KEY ("company_id", "purchase_order_id") REFERENCES "purchase_orders"("company_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "purchase_receipts" ADD CONSTRAINT "purchase_receipts_company_id_actor_id_fkey" FOREIGN KEY ("company_id", "actor_id") REFERENCES "staff"("company_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "purchase_receipt_lines" ADD CONSTRAINT "purchase_receipt_lines_company_id_purchase_order_id_receipt_id_fkey" FOREIGN KEY ("company_id", "purchase_order_id", "receipt_id") REFERENCES "purchase_receipts"("company_id", "purchase_order_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "purchase_receipt_lines" ADD CONSTRAINT "purchase_receipt_lines_company_id_purchase_order_id_purchase_order_line_id_fkey" FOREIGN KEY ("company_id", "purchase_order_id", "purchase_order_line_id") REFERENCES "purchase_order_lines"("company_id", "purchase_order_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "purchase_receipt_lines" ADD CONSTRAINT "purchase_receipt_lines_company_id_site_id_location_id_fkey" FOREIGN KEY ("company_id", "site_id", "location_id") REFERENCES "locations"("company_id", "site_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "purchase_receipt_lines" ADD CONSTRAINT "purchase_receipt_lines_stock_movement_id_fkey" FOREIGN KEY ("stock_movement_id") REFERENCES "stock_movements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
