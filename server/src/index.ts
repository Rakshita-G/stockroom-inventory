import { createServer } from 'node:http';
import { app } from './app.js';
import { attachLiveStock } from './lib/liveStock.js';
import { prisma } from './lib/prisma.js';

async function main() {
  const port = Number(process.env.PORT || 4000);
  const server = createServer(app);
  const live = await attachLiveStock(server);
  server.listen(port, () => {
    console.log(`Server running on http://localhost:${port}`);
    console.log(live.isOnline() ? 'Live stock notifications connected.' : 'Live stock notifications reconnecting.');
  });
  let stopping = false;
  async function stop() {
    if (stopping) return;
    stopping = true;
    await live.close();
    await prisma.$disconnect();
  }
  process.once('SIGINT', () => { void stop(); });
  process.once('SIGTERM', () => { void stop(); });
}
void main().catch(error => {
  console.error('Server startup failed:', error instanceof Error ? error.message : 'Unknown error');
  process.exitCode = 1;
});
