import 'dotenv/config';
import { createInterface } from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { prisma } from '../src/lib/prisma.js';
import { hashPassword } from '../src/lib/auth.js';

async function main() {
  const [companyId, employeeCode] = process.argv.slice(2);

  if (!companyId || !employeeCode) {
    console.error('Usage: npm run staff:set-password -- <companyId> <employeeCode>');
    process.exitCode = 1;
    return;
  }

  const prompt = createInterface({ input, output });

  try {
    const password = await prompt.question('New password (input is visible): ');

    if (password.length < 12) {
      throw new Error('Use a password with at least 12 characters.');
    }

    const passwordHash = await hashPassword(password);

    const result = await prisma.staff.updateMany({
      where: { companyId, employeeCode, isActive: true },
      data: { passwordHash },
    });

    if (result.count !== 1) {
      throw new Error('No single active staff record matched.');
    }

    console.log('Password hash saved for the selected active staff account.');
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Could not set password.');
    process.exitCode = 1;
  } finally {
    prompt.close();
    await prisma.$disconnect();
  }
}

void main();
