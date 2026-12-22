/*
  Warnings:

  - A unique constraint covering the columns `[company_id,employee_code]` on the table `staff` will be added. If there are existing duplicate values, this will fail.
  - Added the required column `employee_code` to the `staff` table without a default value. This is not possible if the table is not empty.

*/
-- AlterTable
ALTER TABLE "staff" ADD COLUMN     "employee_code" TEXT NOT NULL;

-- CreateTable
CREATE TABLE "staff_sites" (
    "company_id" TEXT NOT NULL,
    "staff_id" TEXT NOT NULL,
    "site_id" TEXT NOT NULL,

    CONSTRAINT "staff_sites_pkey" PRIMARY KEY ("company_id","staff_id","site_id")
);

-- CreateIndex
CREATE INDEX "staff_sites_company_id_site_id_idx" ON "staff_sites"("company_id", "site_id");

-- CreateIndex
CREATE UNIQUE INDEX "staff_company_id_employee_code_key" ON "staff"("company_id", "employee_code");

-- AddForeignKey
ALTER TABLE "staff_sites" ADD CONSTRAINT "staff_sites_company_id_staff_id_fkey" FOREIGN KEY ("company_id", "staff_id") REFERENCES "staff"("company_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_sites" ADD CONSTRAINT "staff_sites_company_id_site_id_fkey" FOREIGN KEY ("company_id", "site_id") REFERENCES "sites"("company_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
