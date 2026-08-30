#!/usr/bin/env node
// Verify the configured database is reachable and writable.
//
//   npm run db:check
//
// Reads DATABASE_URL / DATABASE_AUTH_TOKEN (or DATABASE_PATH) from .env, the
// same way the server does, so a pass here means the server will connect too.

import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { db, initDb } from '../db.js';

const url = process.env.DATABASE_URL || `file:${process.env.DATABASE_PATH || './data/picklegen.db'}`;
const remote = url.startsWith('libsql://') || url.startsWith('https://');

console.log(`\ntarget: ${url}`);
console.log(`auth token: ${process.env.DATABASE_AUTH_TOKEN ? 'set' : 'not set'}`);
if (remote && !process.env.DATABASE_AUTH_TOKEN) {
  console.error('\n✗ a remote database needs DATABASE_AUTH_TOKEN. Add it to .env and retry.\n');
  process.exit(1);
}

const step = async (label, fn) => {
  process.stdout.write(`  ${label.padEnd(34)}`);
  try {
    const out = await fn();
    console.log(`ok${out ? `  (${out})` : ''}`);
  } catch (err) {
    console.log('FAILED');
    console.error(`\n✗ ${err.message}\n`);
    if (/UNAUTHORIZED|401|auth/i.test(err.message)) {
      console.error('  The token looks wrong or expired. Generate a fresh one and update .env.\n');
    }
    process.exit(1);
  }
};

console.log('');
await step('connect', async () => {
  const rs = await db.execute('SELECT 1 AS ok');
  return `responded in ${rs.rows.length} row`;
});
await step('create schema', async () => {
  await initDb();
});
// This is a connectivity check, not a tenant operation, so it writes its probe
// into a throwaway club of its own rather than borrowing a real one's rows.
await step('write + read back', async () => {
  const probe = `__dbcheck_${Date.now()}`;
  const clubId = randomUUID();
  const ts = new Date().toISOString();
  await db.execute({
    sql: 'INSERT INTO clubs (id, name, slug, created_at) VALUES (?, ?, ?, ?)',
    args: [clubId, probe, probe, ts],
  });
  const rs = await db.execute({ sql: 'SELECT name FROM clubs WHERE id = ?', args: [clubId] });
  const found = rs.rows[0]?.name === probe;
  await db.execute({ sql: 'DELETE FROM clubs WHERE id = ?', args: [clubId] });
  if (!found) throw new Error('wrote a row but could not read it back');
});
await step('transaction (rollback safe)', async () => {
  const tx = await db.transaction('write');
  await tx.execute('SELECT COUNT(*) FROM members');
  await tx.rollback();
});

const count = async (table) =>
  Number((await db.execute(`SELECT COUNT(*) AS n FROM ${table}`)).rows[0].n);

console.log(`\n✓ database is reachable and writable`);
console.log(`  clubs:   ${await count('clubs')}`);
console.log(`  rosters: ${await count('rosters')} across all clubs`);
console.log(`  players: ${await count('members')} across all clubs`);
console.log(`  history: ${await count('sessions')} saved sessions\n`);
process.exit(0);
