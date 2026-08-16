#!/usr/bin/env node
// Verify the configured database is reachable and writable.
//
//   npm run db:check
//
// Reads DATABASE_URL / DATABASE_AUTH_TOKEN (or DATABASE_PATH) from .env, the
// same way the server does, so a pass here means the server will connect too.

import 'dotenv/config';
import { db, initDb, listMembers, listRosters, listSessions } from '../db.js';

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
await step('write + read back', async () => {
  const probe = `__dbcheck_${Date.now()}`;
  const [roster] = await listRosters();
  await db.execute({
    sql: `INSERT INTO members (id, roster_id, name, gender, rank, active, created_at, updated_at)
          VALUES (?, ?, ?, 'F', 9999, 0, ?, ?)`,
    args: [probe, roster?.id ?? null, probe, new Date().toISOString(), new Date().toISOString()],
  });
  const rs = await db.execute({ sql: 'SELECT name FROM members WHERE id = ?', args: [probe] });
  const found = rs.rows[0]?.name === probe;
  await db.execute({ sql: 'DELETE FROM members WHERE id = ?', args: [probe] });
  if (!found) throw new Error('wrote a row but could not read it back');
});
await step('transaction (rollback safe)', async () => {
  const tx = await db.transaction('write');
  await tx.execute('SELECT COUNT(*) FROM members');
  await tx.rollback();
});

const [rosters, members, sessions] = [await listRosters(), await listMembers(), await listSessions()];
console.log(`\n✓ database is reachable and writable`);
console.log(`  rosters: ${rosters.length} (${rosters.map((r) => r.name).join(', ') || 'none'})`);
console.log(`  players: ${members.length} across all rosters`);
console.log(`  history: ${sessions.length} saved session${sessions.length === 1 ? '' : 's'}\n`);
process.exit(0);
