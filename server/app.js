import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { existsSync } from 'node:fs';

import {
  hashPassword,
  verifyPassword,
  setSessionCookie,
  clearSessionCookie,
  authenticate,
  requireAuth,
} from './auth.js';
import { createClub, getLoginByUsername, getLogin, setPassword, UsernameTakenError } from './db.js';
import rosterRoutes from './routes/roster.js';
import sessionRoutes from './routes/sessions.js';
import settingsRoutes from './routes/settings.js';

const here = dirname(fileURLToPath(import.meta.url));
const distDir = join(here, '..', 'dist');

const MIN_PASSWORD = 8;
const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,31}$/;

/**
 * Build the server. Split out from index.js so the multi-tenancy tests can
 * drive every route through app.inject() without binding a port.
 */
export async function buildApp({ logger } = {}) {
  const app = Fastify({
    logger: logger ?? { level: process.env.NODE_ENV === 'production' ? 'info' : 'warn' },
  });

  await app.register(cookie, { secret: process.env.SESSION_SECRET });
  await app.register(rateLimit, { global: false });

  // -------------------------------------------------------------------------
  // Public routes -- the only ones that do not require a signed-in club
  // -------------------------------------------------------------------------

  // A static liveness probe. Deliberately touches nothing: a database hiccup
  // must not read as a dead instance and get the service restarted.
  app.get('/api/health', async () => ({ ok: true }));

  app.post(
    '/api/login',
    {
      // Slow down password guessing without getting in a real admin's way.
      config: { rateLimit: { max: 10, timeWindow: '5 minutes' } },
    },
    async (request, reply) => {
      const { username, password } = request.body ?? {};
      if (typeof username !== 'string' || typeof password !== 'string') {
        return reply.code(401).send({ error: 'wrong username or password.' });
      }

      // The username is what resolves the club -- they are globally unique.
      const login = await getLoginByUsername(username);
      if (!login || !verifyPassword(password, login.passwordHash)) {
        return reply.code(401).send({ error: 'wrong username or password.' });
      }

      setSessionCookie(reply, { clubId: login.clubId, loginId: login.id });
      return { ok: true };
    },
  );

  app.post('/api/logout', async (_request, reply) => {
    clearSessionCookie(reply);
    return { ok: true };
  });

  /**
   * Register a club. Gated by one shared INVITE_CODE env var -- rotating it is
   * an env edit, which is why there is no invite-code table.
   */
  app.post(
    '/api/clubs',
    { config: { rateLimit: { max: 5, timeWindow: '1 hour' } } },
    async (request, reply) => {
      const inviteCode = (process.env.INVITE_CODE || '').trim();
      if (!inviteCode) {
        app.log.error('INVITE_CODE is not set; registration is closed.');
        return reply.code(503).send({ error: 'registration is not open right now.' });
      }

      const { clubName, contactEmail, username, password } = request.body ?? {};
      const supplied = typeof request.body?.inviteCode === 'string' ? request.body.inviteCode.trim() : '';
      if (supplied !== inviteCode) {
        return reply.code(403).send({ error: 'that invite code is not valid.' });
      }

      if (typeof clubName !== 'string' || !clubName.trim()) {
        return reply.code(400).send({ error: 'give the club a name.' });
      }
      if (clubName.trim().length > 60) {
        return reply.code(400).send({ error: 'keep the club name under 60 characters.' });
      }
      if (typeof contactEmail !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail.trim())) {
        // Nothing is ever sent here. It exists so a locked-out club can be
        // identified and helped back in by hand.
        return reply.code(400).send({ error: 'give a contact email address.' });
      }
      const user = typeof username === 'string' ? username.trim().toLowerCase() : '';
      if (!USERNAME_RE.test(user)) {
        return reply.code(400).send({
          error: 'usernames are 3-32 characters: letters, numbers, dots, dashes or underscores.',
        });
      }
      if (typeof password !== 'string' || password.length < MIN_PASSWORD) {
        return reply.code(400).send({ error: `use a password of at least ${MIN_PASSWORD} characters.` });
      }

      let created;
      try {
        created = await createClub({
          name: clubName,
          contactEmail,
          username: user,
          passwordHash: hashPassword(password),
        });
      } catch (err) {
        if (err instanceof UsernameTakenError) {
          // Usernames are unique across every club, so this is a collision
          // real people will hit. Say so plainly rather than "already exists".
          return reply.code(409).send({ error: err.message });
        }
        throw err;
      }

      // Sign the new club straight in -- they just proved who they are.
      setSessionCookie(reply, { clubId: created.club.id, loginId: created.loginId });
      return reply.code(201).send({ club: { name: created.club.name } });
    },
  );

  // Whether this browser is signed in, and to which club. Nothing is known
  // before sign-in, so the club name only ever comes back to an authed caller.
  app.get('/api/me', async (request) => {
    const auth = await authenticate(request);
    return {
      authenticated: !!auth,
      clubName: auth?.club.name ?? null,
    };
  });

  // -------------------------------------------------------------------------
  // Everything else under /api requires a signed-in club
  // -------------------------------------------------------------------------

  await app.register(async (instance) => {
    instance.addHook('preHandler', requireAuth);

    /**
     * Change the club's shared password. This signs every device out --
     * including this one, so a fresh cookie is issued on the way back.
     */
    instance.post('/api/password', async (request, reply) => {
      const { currentPassword, newPassword } = request.body ?? {};
      const login = await getLogin(request.club.id, request.loginId);
      if (!login) return reply.code(401).send({ error: 'not signed in.' });

      if (typeof currentPassword !== 'string' || !verifyPassword(currentPassword, login.passwordHash)) {
        return reply.code(403).send({ error: 'that is not the current password.' });
      }
      if (typeof newPassword !== 'string' || newPassword.length < MIN_PASSWORD) {
        return reply.code(400).send({ error: `use a password of at least ${MIN_PASSWORD} characters.` });
      }

      await setPassword(request.club.id, request.loginId, hashPassword(newPassword));
      setSessionCookie(reply, { clubId: request.club.id, loginId: request.loginId });
      return { ok: true, signedOutEverywhere: true };
    });

    await instance.register(rosterRoutes);
    await instance.register(sessionRoutes);
    await instance.register(settingsRoutes);
  });

  // -------------------------------------------------------------------------
  // Static frontend (same origin as the API -- no CORS, one deploy)
  // -------------------------------------------------------------------------

  if (existsSync(distDir)) {
    await app.register(fastifyStatic, { root: distDir });
    // SPA fallback: any non-API path serves index.html.
    app.setNotFoundHandler((request, reply) => {
      if (request.raw.url?.startsWith('/api/')) {
        return reply.code(404).send({ error: 'not found.' });
      }
      return reply.sendFile('index.html');
    });
  } else {
    app.log.warn(`No build found at ${distDir}. Run "npm run build", or use "npm run dev".`);
  }

  return app;
}
