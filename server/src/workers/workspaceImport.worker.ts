import { startImportWorker, closeImportQueue } from '../lib/workspaceImport.js';
import { prisma } from '../lib/prisma.js';
import { prisma as loaderPrisma } from '../config/prisma.js';

const worker = startImportWorker();
worker.on('ready', () => console.log('Workspace Excel import worker ready.'));
async function shutdown() {
  await worker.close();
  await closeImportQueue();
  await Promise.all([prisma.$disconnect(), loaderPrisma.$disconnect()]);
}
process.once('SIGINT', () => { void shutdown(); });
process.once('SIGTERM', () => { void shutdown(); });
