import { prisma } from "../config/prisma.js";

async function main() {
  try {
    await prisma.$connect();

    console.log("PostgreSQL connection successful");

    const companyCount = await prisma.company.count();
    const itemCount = await prisma.itemVariant.count();

    console.table({
      companies: companyCount,
      itemVariants: itemCount
    });

    console.log("Prisma database test passed");
  } catch (error) {
    console.error("Database connection test failed:", error);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

main();