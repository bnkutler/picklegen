#!/usr/bin/env node
// Generate the ADMIN_PASSWORD_HASH value for .env
//
//   npm run hash-password -- "the shared password"
//
// Or run it with no argument and type the password when prompted.

import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { hashPassword } from '../auth.js';

const fromArgv = process.argv.slice(2).join(' ').trim();

const password = fromArgv || (await promptForPassword());

if (!password) {
  console.error('No password provided.');
  process.exit(1);
}
if (password.length < 8) {
  console.error('Use a password of at least 8 characters.');
  process.exit(1);
}

console.log('\nAdd this line to your .env file:\n');
console.log(`ADMIN_PASSWORD_HASH=${hashPassword(password)}\n`);

async function promptForPassword() {
  const rl = createInterface({ input: stdin, output: stdout });
  const answer = await rl.question('Shared admin password: ');
  rl.close();
  return answer.trim();
}
