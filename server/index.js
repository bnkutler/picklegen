import 'dotenv/config';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { existsSync } from 'node:fs';

import {
  verifyPassword,
  setSessionCookie,
  clearSessionCookie,
  isAuthenticated,
  requireAuth,
} from './auth.js';
import { initDb, getSettings } from './db.js';
import rosterRoutes from './routes/roster.js';
import sessionRoutes from './routes/sessions.js';
import settingsRoutes from './routes/settings.js';

const here = dirname(fileURLToPath(import.meta.url));
const distDir = join(here, '..', 'dist');
const isProd = process.env.NODE_ENV === 'production';

const app = Fastify({
  logger: { level: isProd ? 'info' : 'warn' },
});

if (!process.env.SESSION_SECRET) {
  app.log.error('SESSION_SECRET is not set. Copy .env.example to .env and fill it in.');
  process.exit(1);
}

// Check the login config at boot and say plainly what's wrong, rather than
// letting every sign-in fail with an unexplained "wrong username or password".
// The hash is never logged -- only its shape.
{
  const hash = (process.env.ADMIN_PASSWORD_HASH || '').trim();
  const user = (process.env.ADMIN_USERNAME || 'admin').trim();
  if (!hash) {
    app.log.error(
      'LOGIN CONFIG: ADMIN_PASSWORD_HASH is not set — nobody can sign in. Generate one with: npm run hash-password',
    );
  } else if (hash.startsWith('ADMIN_PASSWORD_HASH=')) {
    app.log.error(
      'LOGIN CONFIG: ADMIN_PASSWORD_HASH still has the "ADMIN_PASSWORD_HASH=" prefix in its value. ' +
        'Set the value to just the part AFTER the "=".',
    );
  } else if (!/^[0-9a-f]{32}:[0-9a-f]{128}$/.test(hash)) {
    app.log.error(
      `LOGIN CONFIG: ADMIN_PASSWORD_HASH is malformed — got ${hash.length} characters, expected 161 ` +
        'in the form <32 hex>:<128 hex>. It was probably truncated when pasted.',
    );
  } else {
    app.log.info(`LOGIN CONFIG: ok — username "${user}", password hash looks valid.`);
  }
}

await app.register(cookie, { secret: process.env.SESSION_SECRET });
await app.register(rateLimit, { global: false });

// ---------------------------------------------------------------------------
// Auth (the only unauthenticated API routes)
// ---------------------------------------------------------------------------

app.post(
  '/api/login',
  {
    // Slow down password guessing without getting in a real admin's way.
    config: { rateLimit: { max: 10, timeWindow: '5 minutes' } },
  },
  async (request, reply) => {
    const { username, password } = request.body ?? {};
    // Trim: values pasted into a hosting dashboard often carry stray
    // whitespace or a trailing newline, which would silently fail every login.
    const expectedUser = (process.env.ADMIN_USERNAME || 'admin').trim();
    const storedHash = (process.env.ADMIN_PASSWORD_HASH || '').trim();

    if (!storedHash) {
      app.log.error('ADMIN_PASSWORD_HASH is not set; run: npm run hash-password');
      return reply.code(503).send({ error: 'server is not configured for login yet.' });
    }

    const ok =
      typeof username === 'string' &&
      typeof password === 'string' &&
      username.trim() === expectedUser &&
      verifyPassword(password, storedHash);

    if (!ok) return reply.code(401).send({ error: 'wrong username or password.' });

    setSessionCookie(reply);
    return { ok: true };
  },
);

app.post('/api/logout', async (_request, reply) => {
  clearSessionCookie(reply);
  return { ok: true };
});

// The club name comes back unauthenticated so the sign-in screen can show
// whose club this is before anyone has signed in.
//
// This is also the health check path, so a database hiccup must not read as a
// dead service and get the instance restarted: fall back to no club name and
// still answer 200.
app.get('/api/me', async (request) => {
  let clubName = null;
  try {
    clubName = (await getSettings()).clubName;
  } catch (err) {
    app.log.warn(`could not read settings for /api/me: ${err.message}`);
  }
  return { authenticated: isAuthenticated(request), clubName };
});

// ---------------------------------------------------------------------------
// Everything else under /api requires the shared login
// ---------------------------------------------------------------------------

await app.register(async (instance) => {
  instance.addHook('preHandler', requireAuth);
  await instance.register(rosterRoutes);
  await instance.register(sessionRoutes);
  await instance.register(settingsRoutes);
});

// ---------------------------------------------------------------------------
// Static frontend (same origin as the API — no CORS, one deploy)
// ---------------------------------------------------------------------------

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

// Create the schema before accepting traffic.
await initDb();

const port = Number(process.env.PORT) || 3000;
await app.listen({ port, host: '0.0.0.0' });
console.log(`picklegen listening on http://localhost:${port}`);
