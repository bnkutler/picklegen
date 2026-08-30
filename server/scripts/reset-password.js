#!/usr/bin/env node
// Reset a club's shared password from the command line.
//
//   npm run reset-password -- <username>
//
// Nothing is ever emailed by this app, so this is the ONLY way a locked-out
// club gets back in. It also signs every one of that club's devices out, the
// same as a password change from the settings page.
//
// Run with no username to list the clubs that exist.

import 'dotenv/config';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { hashPassword } from '../auth.js';
import { db, initDb, getLoginByUsername, setPassword } from '../db.js';

await initDb();

const username = process.argv.slice(2).join(' ').trim();

if (!username) {
  const rs = await db.execute(
    `SELECT l.username, c.name, c.contact_email
       FROM club_logins l JOIN clubs c ON c.id = l.club_id
      ORDER BY c.created_at ASC`,
  );
  console.log('\nUsage: npm run reset-password -- <username>\n');
  console.log(rs.rows.length ? 'Registered clubs:' : 'No clubs are registered yet.');
  for (const r of rs.rows) {
    console.log(`  ${String(r.username).padEnd(24)} ${r.name}  <${r.contact_email ?? 'no email'}>`);
  }
  console.log('');
  process.exit(rs.rows.length ? 0 : 1);
}

const login = await getLoginByUsername(username);
if (!login) {
  console.error(`\n✗ no login called "${username}". Run with no argument to list them.\n`);
  process.exit(1);
}

const password = await promptForPassword();
if (password.length < 8) {
  console.error('\n✗ use a password of at least 8 characters.\n');
  process.exit(1);
}

await setPassword(login.clubId, login.id, hashPassword(password));
console.log(`\n✓ password reset for "${login.username}".`);
console.log('  Every device signed in to that club has been signed out.\n');
process.exit(0);

async function promptForPassword() {
  const rl = createInterface({ input: stdin, output: stdout });
  const answer = await rl.question(`New shared password for "${username}": `);
  rl.close();
  return answer.trim();
}
