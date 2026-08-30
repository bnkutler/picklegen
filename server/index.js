import 'dotenv/config';
import { buildApp } from './app.js';
import { initDb } from './db.js';

if (!process.env.SESSION_SECRET) {
  console.error('SESSION_SECRET is not set. Copy .env.example to .env and fill it in.');
  process.exit(1);
}

const app = await buildApp();

// Registration is the only way a club comes into existence, and it is gated by
// this one shared code. Say so at boot rather than letting every attempt fail
// with an unexplained 503.
if (!(process.env.INVITE_CODE || '').trim()) {
  app.log.warn('INVITE_CODE is not set — no new club can register until it is.');
}

// Create the schema before accepting traffic.
await initDb();

const port = Number(process.env.PORT) || 3000;
await app.listen({ port, host: '0.0.0.0' });
console.log(`picklegen listening on http://localhost:${port}`);
