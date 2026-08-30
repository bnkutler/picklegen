import { scryptSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { getClub } from './db.js';

const COOKIE_NAME = 'pg_session';
const MAX_AGE_DAYS = 30;
const MAX_AGE_MS = MAX_AGE_DAYS * 24 * 60 * 60 * 1000;

/** Produce a storable "salt:hash" string for a club's shared password. */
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

/**
 * The cookie now carries identity. Before this it held only `{ iat }` -- a
 * signed "somebody logged in" token with no way to tell which club was asking.
 */
export function setSessionCookie(reply, { clubId, loginId }) {
  reply.setCookie(COOKIE_NAME, JSON.stringify({ clubId, loginId, iat: Date.now() }), {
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

/** Signature and age only -- no database. Returns the raw claims, or null. */
export function readSession(request) {
  const raw = request.cookies?.[COOKIE_NAME];
  if (!raw) return null;
  const unsigned = request.unsignCookie(raw);
  if (!unsigned.valid || !unsigned.value) return null;
  try {
    const { clubId, loginId, iat } = JSON.parse(unsigned.value);
    if (typeof iat !== 'number' || typeof clubId !== 'string' || typeof loginId !== 'string') {
      return null;
    }
    if (Date.now() - iat >= MAX_AGE_MS) return null;
    return { clubId, loginId, iat };
  } catch {
    return null;
  }
}

/**
 * Resolve the signed-in club, or null.
 *
 * "Sign out everywhere" rides on the `iat` the cookie already carried: a
 * password change stamps clubs.sessions_valid_after, and every cookie minted
 * before that instant stops being accepted. With one password shared by a
 * club's admins, that is how a club evicts someone who has left.
 */
export async function authenticate(request) {
  const session = readSession(request);
  if (!session) return null;

  const club = await getClub(session.clubId);
  if (!club) return null;
  if (club.sessionsValidAfter && session.iat < Date.parse(club.sessionsValidAfter)) return null;

  return { club, loginId: session.loginId };
}

/**
 * Fastify preHandler that gates every /api route except the public ones, and
 * attaches the club every downstream query scopes itself to.
 */
export async function requireAuth(request, reply) {
  const auth = await authenticate(request);
  if (!auth) return reply.code(401).send({ error: 'not signed in.' });
  request.club = auth.club;
  request.loginId = auth.loginId;
}
