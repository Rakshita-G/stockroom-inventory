/*
  Warnings:

  - A unique constraint covering the columns `[company_id,id]` on the table `staff_roles` will be added. If there are existing duplicate values, this will fail.

*/
-- CreateTable
CREATE TABLE "staff" (
    "id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "role_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "staff_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "staff_company_id_role_id_idx" ON "staff"("company_id", "role_id");

-- CreateIndex
CREATE UNIQUE INDEX "staff_company_id_id_key" ON "staff"("company_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "staff_roles_company_id_id_key" ON "staff_roles"("company_id", "id");

-- AddForeignKey
ALTER TABLE "staff" ADD CONSTRAINT "staff_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff" ADD CONSTRAINT "staff_company_id_role_id_fkey" FOREIGN KEY ("company_id", "role_id") REFERENCES "staff_roles"("company_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
