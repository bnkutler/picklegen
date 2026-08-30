// Two clubs, both populated, driven through the real HTTP routes.
//
// This is the test that matters for multi-tenancy: signature changes and
// careful WHERE clauses are only a claim until something stands up a second
// club and checks that the first one cannot see it.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Point the client at a throwaway file BEFORE db.js is imported -- it builds
// its libsql client from the environment at module load.
const tmpDir = mkdtempSync(join(tmpdir(), 'picklegen-tenancy-'));
process.env.DATABASE_URL = '';
process.env.DATABASE_PATH = join(tmpDir, 'tenancy.db');
process.env.SESSION_SECRET = 'test-secret-not-used-anywhere-real';
process.env.INVITE_CODE = 'open-sesame';
delete process.env.DATABASE_AUTH_TOKEN;

const { buildApp } = await import('./app.js');
const { initDb } = await import('./db.js');

let app;

/** Pull the signed session cookie out of a response, ready to send back. */
function cookieFrom(res) {
  const raw = res.headers['set-cookie'];
  const all = Array.isArray(raw) ? raw : [raw];
  const found = all.find((c) => typeof c === 'string' && c.startsWith('pg_session='));
  if (!found) throw new Error('no session cookie was set');
  return found.split(';')[0];
}

const as = (cookie, opts) => app.inject({ ...opts, headers: { ...opts.headers, cookie } });

async function register(clubName, username) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/clubs',
    payload: {
      clubName,
      inviteCode: 'open-sesame',
      contactEmail: `${username}@example.test`,
      username,
      password: 'a-good-password',
    },
  });
  expect(res.statusCode).toBe(201);
  return cookieFrom(res);
}

/** Give a club two rosters, eight players and one saved session. */
async function seed(cookie, prefix) {
  // A newly registered club starts with nothing at all -- it names its own
  // first roster.
  const empty = JSON.parse((await as(cookie, { method: 'GET', url: '/api/roster' })).body);
  expect(empty).toEqual({ rosters: [], members: [] });

  const first = await as(cookie, {
    method: 'POST',
    url: '/api/rosters',
    payload: { name: `${prefix} first roster` },
  });
  expect(first.statusCode).toBe(201);
  const rosterId = JSON.parse(first.body).roster.id;

  for (const gender of ['M', 'F']) {
    for (let i = 1; i <= 4; i += 1) {
      const res = await as(cookie, {
        method: 'POST',
        url: '/api/roster',
        payload: { rosterId, name: `${prefix}-${gender}${i}`, gender },
      });
      expect(res.statusCode).toBe(201);
    }
  }

  const second = await as(cookie, {
    method: 'POST',
    url: '/api/rosters',
    payload: { name: `${prefix} second roster`, copyFromRosterId: rosterId },
  });
  expect(second.statusCode).toBe(201);

  const members = JSON.parse(second.body).members.filter((m) => m.rosterId === rosterId);
  const men = members.filter((m) => m.gender === 'M');

  const gen = await as(cookie, {
    method: 'POST',
    url: '/api/generate',
    payload: {
      plan: { courts: 1, rounds: [{ type: 'gendered', ranked: true }] },
      presentPlayerIds: men.map((m) => m.id),
    },
  });
  expect(gen.statusCode).toBe(200);
  const generated = JSON.parse(gen.body);

  const saved = await as(cookie, {
    method: 'POST',
    url: '/api/sessions',
    payload: {
      label: `${prefix} night`,
      instruction: '',
      seed: generated.seed,
      plan: generated.plan,
      players: generated.players,
      result: generated.result,
    },
  });
  expect(saved.statusCode).toBe(201);

  await as(cookie, {
    method: 'PUT',
    url: '/api/settings',
    payload: { clubName: `${prefix} club`, scoreRanking: 'wins' },
  });

  return {
    rosterId,
    secondRosterId: JSON.parse(second.body).roster.id,
    memberIds: members.map((m) => m.id),
    sessionId: JSON.parse(saved.body).session.id,
  };
}

let alpha;
let bravo;
let alphaCookie;
let bravoCookie;

beforeAll(async () => {
  await initDb();
  app = await buildApp({ logger: false });
  await app.ready();

  alphaCookie = await register('Alpha Pickleball', 'alpha-admin');
  bravoCookie = await register('Bravo Pickleball', 'bravo-admin');
  alpha = await seed(alphaCookie, 'alpha');
  bravo = await seed(bravoCookie, 'bravo');
}, 30_000);

afterAll(async () => {
  await app?.close();
  rmSync(tmpDir, { recursive: true, force: true });
});

describe('registration and sign-in', () => {
  it('refuses a username another club already holds', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/clubs',
      payload: {
        clubName: 'Charlie Pickleball',
        inviteCode: 'open-sesame',
        contactEmail: 'charlie@example.test',
        username: 'ALPHA-Admin', // same name, different case
        password: 'a-good-password',
      },
    });
    expect(res.statusCode).toBe(409);
    expect(JSON.parse(res.body).error).toMatch(/already taken/i);
  });

  it('refuses a wrong invite code', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/clubs',
      payload: {
        clubName: 'Delta Pickleball',
        inviteCode: 'wrong',
        contactEmail: 'delta@example.test',
        username: 'delta-admin',
        password: 'a-good-password',
      },
    });
    expect(res.statusCode).toBe(403);
  });

  it('resolves the club from the username at sign-in', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/login',
      payload: { username: 'bravo-admin', password: 'a-good-password' },
    });
    expect(res.statusCode).toBe(200);

    const me = await as(cookieFrom(res), { method: 'GET', url: '/api/me' });
    expect(JSON.parse(me.body)).toMatchObject({ authenticated: true, clubName: 'bravo club' });
  });

  it('tells an anonymous caller nothing about any club', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/me' });
    expect(JSON.parse(res.body)).toEqual({ authenticated: false, clubName: null });
  });

  it('answers the health probe without touching the database', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ ok: true });
  });
});

describe('club A never sees club B', () => {
  it('scopes the roster snapshot', async () => {
    const snap = JSON.parse((await as(alphaCookie, { method: 'GET', url: '/api/roster' })).body);

    expect(snap.rosters).toHaveLength(2);
    expect(snap.rosters.map((r) => r.id).sort()).toEqual([alpha.rosterId, alpha.secondRosterId].sort());
    expect(snap.members.length).toBeGreaterThan(0);

    const bravoIds = new Set([bravo.rosterId, bravo.secondRosterId, ...bravo.memberIds]);
    for (const m of snap.members) {
      expect(m.name.startsWith('alpha-')).toBe(true);
      expect(bravoIds.has(m.id)).toBe(false);
      expect(bravoIds.has(m.rosterId)).toBe(false);
    }
  });

  it('scopes saved sessions', async () => {
    const body = JSON.parse((await as(alphaCookie, { method: 'GET', url: '/api/sessions' })).body);
    expect(body.sessions).toHaveLength(1);
    expect(body.sessions[0].id).toBe(alpha.sessionId);
    expect(body.sessions[0].label).toBe('alpha night');
  });

  it('scopes settings, and the club name is per club', async () => {
    const a = JSON.parse((await as(alphaCookie, { method: 'GET', url: '/api/settings' })).body);
    const b = JSON.parse((await as(bravoCookie, { method: 'GET', url: '/api/settings' })).body);
    expect(a.settings.clubName).toBe('alpha club');
    expect(b.settings.clubName).toBe('bravo club');
  });

  it("a settings write does not touch the other club's settings", async () => {
    await as(alphaCookie, {
      method: 'PUT',
      url: '/api/settings',
      payload: { rankStrength: { mode: 'custom', groups: { high: 6, medium: 10, low: 14 } } },
    });
    const b = JSON.parse((await as(bravoCookie, { method: 'GET', url: '/api/settings' })).body);
    expect(b.settings.rankStrength.mode).toBe('auto');
    expect(b.settings.clubName).toBe('bravo club');
  });
});

describe("club A cannot reach club B's rows by id", () => {
  it('cannot rename or delete their roster', async () => {
    const rename = await as(alphaCookie, {
      method: 'PATCH',
      url: `/api/rosters/${bravo.rosterId}`,
      payload: { name: 'pwned' },
    });
    expect(rename.statusCode).toBe(404);

    const del = await as(alphaCookie, { method: 'DELETE', url: `/api/rosters/${bravo.rosterId}` });
    expect(del.statusCode).toBe(404);

    const snap = JSON.parse((await as(bravoCookie, { method: 'GET', url: '/api/roster' })).body);
    expect(snap.rosters).toHaveLength(2);
    expect(snap.rosters.some((r) => r.name === 'pwned')).toBe(false);
  });

  it('cannot edit or delete their members', async () => {
    const target = bravo.memberIds[0];

    const patch = await as(alphaCookie, {
      method: 'PATCH',
      url: `/api/roster/${target}`,
      payload: { name: 'pwned' },
    });
    expect(patch.statusCode).toBe(404);

    const del = await as(alphaCookie, { method: 'DELETE', url: `/api/roster/${target}` });
    expect(del.statusCode).toBe(404);

    const snap = JSON.parse((await as(bravoCookie, { method: 'GET', url: '/api/roster' })).body);
    expect(snap.members.every((m) => m.name.startsWith('bravo-'))).toBe(true);
    expect(snap.members.some((m) => m.id === target)).toBe(true);
  });

  it('cannot read or delete their saved session', async () => {
    const read = await as(alphaCookie, { method: 'GET', url: `/api/sessions/${bravo.sessionId}` });
    expect(read.statusCode).toBe(404);

    const del = await as(alphaCookie, { method: 'DELETE', url: `/api/sessions/${bravo.sessionId}` });
    expect(del.statusCode).toBe(404);

    const still = JSON.parse((await as(bravoCookie, { method: 'GET', url: '/api/sessions' })).body);
    expect(still.sessions).toHaveLength(1);
  });

  it('cannot copy their roster into a new one', async () => {
    const res = await as(alphaCookie, {
      method: 'POST',
      url: '/api/rosters',
      payload: { name: 'stolen', copyFromRosterId: bravo.rosterId },
    });
    expect(res.statusCode).toBe(400);

    const snap = JSON.parse((await as(alphaCookie, { method: 'GET', url: '/api/roster' })).body);
    expect(snap.rosters.some((r) => r.name === 'stolen')).toBe(false);
    expect(snap.members.every((m) => m.name.startsWith('alpha-'))).toBe(true);
  });

  it('cannot reorder their roster', async () => {
    const res = await as(alphaCookie, {
      method: 'PUT',
      url: '/api/roster/order',
      payload: { rosterId: bravo.rosterId, gender: 'M', orderedIds: bravo.memberIds },
    });
    expect(res.statusCode).toBe(400);
  });

  it('cannot add a player to their roster', async () => {
    const res = await as(alphaCookie, {
      method: 'POST',
      url: '/api/roster',
      payload: { rosterId: bravo.rosterId, name: 'intruder', gender: 'M' },
    });
    expect(res.statusCode).toBe(400);

    const snap = JSON.parse((await as(bravoCookie, { method: 'GET', url: '/api/roster' })).body);
    expect(snap.members.some((m) => m.name === 'intruder')).toBe(false);
  });

  it('cannot generate matchups from their players', async () => {
    const res = await as(alphaCookie, {
      method: 'POST',
      url: '/api/generate',
      payload: {
        plan: { courts: 1, rounds: [{ type: 'gendered', ranked: true }] },
        presentPlayerIds: bravo.memberIds.slice(0, 4),
      },
    });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).error).toMatch(/no longer on the roster/i);
  });
});

describe('sign out everywhere', () => {
  it('rejects every cookie issued before a password change', async () => {
    // A second browser for the same club, signed in before the change.
    const other = cookieFrom(
      await app.inject({
        method: 'POST',
        url: '/api/login',
        payload: { username: 'alpha-admin', password: 'a-good-password' },
      }),
    );
    expect((await as(other, { method: 'GET', url: '/api/roster' })).statusCode).toBe(200);

    const changed = await as(alphaCookie, {
      method: 'POST',
      url: '/api/password',
      payload: { currentPassword: 'a-good-password', newPassword: 'a-different-password' },
    });
    expect(changed.statusCode).toBe(200);

    // The departed admin's browser is out...
    expect((await as(other, { method: 'GET', url: '/api/roster' })).statusCode).toBe(401);
    expect((await as(alphaCookie, { method: 'GET', url: '/api/roster' })).statusCode).toBe(401);

    // ...but whoever made the change was handed a fresh cookie and stays in.
    expect((await as(cookieFrom(changed), { method: 'GET', url: '/api/roster' })).statusCode).toBe(200);

    // The old password no longer works; the new one does.
    const stale = await app.inject({
      method: 'POST',
      url: '/api/login',
      payload: { username: 'alpha-admin', password: 'a-good-password' },
    });
    expect(stale.statusCode).toBe(401);

    const fresh = await app.inject({
      method: 'POST',
      url: '/api/login',
      payload: { username: 'alpha-admin', password: 'a-different-password' },
    });
    expect(fresh.statusCode).toBe(200);

    // Club B is untouched by any of it.
    expect((await as(bravoCookie, { method: 'GET', url: '/api/roster' })).statusCode).toBe(200);
  });
});
