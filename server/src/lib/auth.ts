import { createHmac, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { NextFunction, Request, Response } from 'express';

const scrypt = promisify(scryptCallback);
const TOKEN_LIFETIME_SECONDS = 8 * 60 * 60;

export interface AuthClaims {
  staffId: string;
  companyId: string;
  expiresAt: number;
}

export interface AuthenticatedRequest extends Request {
  auth?: AuthClaims;
}

function jwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret || Buffer.byteLength(secret, 'utf8') < 32) {
    throw new Error('JWT_SECRET must contain at least 32 bytes.');
  }
  return secret;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString('hex');
  const derived = await scrypt(password, salt, 64) as Buffer;
  return `scrypt$${salt}$${derived.toString('hex')}`;
}

export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  const [algorithm, salt, expectedHex] = encoded.split('$');
  if (algorithm !== 'scrypt' || !/^[0-9a-f]{32}$/i.test(salt ?? '')
    || !/^[0-9a-f]{128}$/i.test(expectedHex ?? '')) {
    return false;
  }
  const actual = await scrypt(password, salt, 64) as Buffer;
  const expected = Buffer.from(expectedHex, 'hex');
  return timingSafeEqual(actual, expected);
}

function signature(input: string): Buffer {
  return createHmac('sha256', jwtSecret()).update(input).digest();
}

export function issueAccessToken(staffId: string, companyId: string): string {
  const issuedAt = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({
    sub: staffId,
    companyId,
    iat: issuedAt,
    exp: issuedAt + TOKEN_LIFETIME_SECONDS,
  })).toString('base64url');
  const unsigned = `${header}.${payload}`;
  return `${unsigned}.${signature(unsigned).toString('base64url')}`;
}

export function verifyAccessToken(token: string): AuthClaims | null {
  try {
    const [headerPart, payloadPart, signaturePart, extra] = token.split('.');
    if (!headerPart || !payloadPart || !signaturePart || extra) return null;
    const unsigned = `${headerPart}.${payloadPart}`;
    const actualSignature = Buffer.from(signaturePart, 'base64url');
    const expectedSignature = signature(unsigned);
    if (actualSignature.length !== expectedSignature.length
      || !timingSafeEqual(actualSignature, expectedSignature)) return null;

    const header = JSON.parse(Buffer.from(headerPart, 'base64url').toString('utf8')) as { alg?: string; typ?: string };
    const payload = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8')) as {
      sub?: unknown;
      companyId?: unknown;
      exp?: unknown;
    };
    if (header.alg !== 'HS256' || header.typ !== 'JWT'
      || typeof payload.sub !== 'string' || typeof payload.companyId !== 'string'
      || typeof payload.exp !== 'number' || !Number.isSafeInteger(payload.exp) || payload.exp <= Math.floor(Date.now() / 1000)) return null;
    return { staffId: payload.sub, companyId: payload.companyId, expiresAt: payload.exp };
  } catch {
    return null;
  }
}

export function authenticate(req: Request, res: Response, next: NextFunction) {
  const authorization = req.header('authorization') ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(authorization);
  if (!match) return res.status(401).json({ error: 'A valid bearer token is required.' });

  try {
    const claims = verifyAccessToken(match[1]);
    if (!claims) return res.status(401).json({ error: 'A valid bearer token is required.' });
    (req as AuthenticatedRequest).auth = claims;
    return next();
  } catch {
    return res.status(503).json({ error: 'Authentication is not configured.' });
  }
}
