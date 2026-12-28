import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import { Client } from 'pg';
import { prisma } from './prisma.js';
import { verifyAccessToken, type AuthClaims } from './auth.js';

const CHANNEL = 'stockroom_stock_changed';
type Change = { companyId: string; siteId: string };
type ServerEvents = {
  'stock:ready': (state: { live: boolean }) => void;
  'stock:changed': (change: { siteId: string }) => void;
};
type ClientEvents = Record<string, never>;
type SocketData = { claims: AuthClaims; sites: string[] };
const room = (companyId: string, siteId: string) => 'stock:' + JSON.stringify([companyId, siteId]);

// No user-supplied room names are accepted. Browsers are permitted from the
// local frontend and configured deployment origins, with same-origin support.
function originAllowed(origin: string | undefined, host: string | undefined) {
  if (!origin) return true; // authenticated non-browser clients
  const allowed = [
    'http://localhost:5173', 'http://127.0.0.1:5173',
    'http://localhost:4173', 'http://127.0.0.1:4173',
    ...(process.env.LIVE_STOCK_ALLOWED_ORIGINS ?? '').split(',').map(s => s.trim()).filter(Boolean),
  ];
  if (allowed.includes(origin)) return true;
  try {
    const url = new URL(origin);
    return url.protocol === 'https:' && url.host === host;
  } catch { return false; }
}

function parseChange(payload: string | undefined): Change | null {
  if (!payload) return null;
  try {
    const change = JSON.parse(payload) as Partial<Change>;
    if (typeof change.companyId === 'string' && change.companyId &&
        typeof change.siteId === 'string' && change.siteId) {
      return { companyId: change.companyId, siteId: change.siteId };
    }
  } catch { /* unrelated or malformed notification */ }
  return null;
}

// Each HTTP server listens on PostgreSQL directly, so a worker, another API
// process, or a database transaction can trigger the same committed refresh.
export async function attachLiveStock(server: HttpServer) {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required for live stock.');
  const io = new Server<ClientEvents, ServerEvents, ClientEvents, SocketData>(server, {
    cors: { origin: true, methods: ['GET', 'POST'] },
    allowRequest: (req, callback) => callback(null, originAllowed(req.headers.origin, req.headers.host)),
  });

  let closing = false;
  let online = false;
  let listener: Client | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;

  io.use(async (socket, next) => {
    try {
      const token: unknown = socket.handshake.auth?.token;
      const claims = typeof token === 'string' ? verifyAccessToken(token) : null;
      if (!claims) return next(new Error('UNAUTHORIZED'));
      const staff = await prisma.staff.findFirst({
        where: { id: claims.staffId, companyId: claims.companyId, isActive: true },
        select: { sites: { select: { siteId: true } } },
      });
      if (!staff) return next(new Error('UNAUTHORIZED'));
      socket.data.claims = claims;
      socket.data.sites = staff.sites.map(s => s.siteId);
      return next();
    } catch {
      return next(new Error('AUTHENTICATION_UNAVAILABLE'));
    }
  });
  io.on('connection', async socket => {
    const { claims, sites } = socket.data;
    const expireIn = claims.expiresAt * 1000 - Date.now();
    if (expireIn <= 0) { socket.disconnect(true); return; }
    const expiry = setTimeout(() => socket.disconnect(true), expireIn);
    socket.once('disconnect', () => clearTimeout(expiry));
    await socket.join(sites.map(siteId => room(claims.companyId, siteId)));
    socket.emit('stock:ready', { live: online });
  });

  const pending = new Map<string, Change>();
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  // Coalesce bursts. Re-check active staff and site assignment at delivery
  // so a revoked assignment cannot keep receiving another site's events.
  async function flush() {
    flushTimer = undefined;
    const batch = [...pending.values()];
    pending.clear();
    for (const change of batch) {
      if (closing) return;
      try {
        const listeners = await io.in(room(change.companyId, change.siteId)).fetchSockets();
        if (listeners.length === 0) continue;
        const assignments = await prisma.staffSite.findMany({
          where: {
            companyId: change.companyId, siteId: change.siteId,
            staffId: { in: [...new Set(listeners.map(s => s.data.claims.staffId))] },
            staff: { isActive: true },
          },
          select: { staffId: true },
        });
        const authorized = new Set(assignments.map(x => x.staffId));
        for (const socket of listeners) {
          const claims = socket.data.claims;
          if (claims.companyId === change.companyId && claims.expiresAt * 1000 > Date.now()
              && authorized.has(claims.staffId)) {
            socket.emit('stock:changed', { siteId: change.siteId });
          } else {
            socket.disconnect(true);
          }
        }
      } catch {
        // No unverified recipient receives an event; clients can reconcile
        // using their periodic authenticated snapshot refresh.
        console.error('Live stock delivery failed; will reconcile on the next refresh.');
      }
    }
  }

  function enqueue(change: Change) {
    if (closing) return;
    pending.set(room(change.companyId, change.siteId), change);
    if (!flushTimer) flushTimer = setTimeout(() => { void flush(); }, 60);
  }

  function scheduleReconnect() {
    if (closing || retry) return;
    retry = setTimeout(() => {
      retry = undefined;
      void connect();
    }, 1500);
  }

  async function connect(): Promise<void> {
    if (closing) return;
    // A dedicated connection is required: LISTEN cannot use a
    // transaction-mode pooled session. Local Docker uses a direct connection.
    const client = new Client({
      connectionString: process.env.LIVE_STOCK_DATABASE_URL || databaseUrl,
      connectionTimeoutMillis: 5000, query_timeout: 5000, keepAlive: true,
    });
    listener = client;
    const lost = () => {
      if (listener !== client) return;
      listener = undefined;
      online = false;
      if (!closing) io.emit('stock:ready', { live: false });
      void client.end().catch(() => {});
      scheduleReconnect();
    };
    client.on('error', lost);
    client.on('end', lost);
    client.on('notification', notice => {
      if (notice.channel !== CHANNEL || listener !== client) return;
      const change = parseChange(notice.payload);
      if (change) enqueue(change);
    });
    try {
      await client.connect();
      await client.query('LISTEN stockroom_stock_changed');
      if (closing || listener !== client) { await client.end().catch(() => {}); return; }
      online = true;
      io.emit('stock:ready', { live: true });
    } catch {
      lost();
    }
  }

  await connect();
  return {
    // Used by integration tests to distinguish a genuine database listener
    // from the client's periodic snapshot recovery.
    isOnline: () => online,
    async close() {
      closing = true;
      if (retry) clearTimeout(retry);
      if (flushTimer) clearTimeout(flushTimer);
      pending.clear();
      const client = listener;
      listener = undefined;
      if (client) await client.end().catch(() => {});
      await new Promise<void>(resolve => io.close(() => resolve()));
    },
  };
}
