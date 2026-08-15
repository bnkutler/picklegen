import { scryptSync, randomBytes, timingSafeEqual } from 'node:crypto';

const COOKIE_NAME = 'pg_session';
const MAX_AGE_DAYS = 30;

/** Produce a storable "salt:hash" string for the shared admin password. */
export function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, expected] = stored.split(':');
  let actual;
  try {
    actual = scryptSync(password, salt, 64);
  } catch {
    return false;
  }
  const expectedBuf = Buffer.from(expected, 'hex');
  if (expectedBuf.length !== actual.length) return false;
  return timingSafeEqual(actual, expectedBuf);
}

export function setSessionCookie(reply) {
  reply.setCookie(COOKIE_NAME, JSON.stringify({ iat: Date.now() }), {
    path: '/',
    httpOnly: true, // not readable from JS -- no token in localStorage
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    signed: true,
    maxAge: MAX_AGE_DAYS * 24 * 60 * 60,
  });
}

export function clearSessionCookie(reply) {
  reply.clearCookie(COOKIE_NAME, { path: '/' });
}

export function isAuthenticated(request) {
  const raw = request.cookies?.[COOKIE_NAME];
  if (!raw) return false;
  const unsigned = request.unsignCookie(raw);
  if (!unsigned.valid || !unsigned.value) return false;
  try {
    const { iat } = JSON.parse(unsigned.value);
    if (typeof iat !== 'number') return false;
    return Date.now() - iat < MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
  } catch {
    return false;
  }
}

/** Fastify preHandler that gates every /api route except the public ones. */
export function requireAuth(request, reply, done) {
  if (isAuthenticated(request)) return done();
  reply.code(401).send({ error: 'not signed in.' });
}
