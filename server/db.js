import { createClient } from '@libsql/client';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

// One client for both environments. Locally it opens a plain SQLite file;
// in production DATABASE_URL points at Turso (libsql://...). Same SQL, same
// code path, so there is no "works on my machine" gap between the two.
const url = process.env.DATABASE_URL || `file:${process.env.DATABASE_PATH || './data/picklegen.db'}`;

if (url.startsWith('file:')) {
  mkdirSync(dirname(url.slice('file:'.length)), { recursive: true });
}

export const db = createClient({
  url,
  authToken: process.env.DATABASE_AUTH_TOKEN,
});

const now = () => new Date().toISOString();
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

// Rank-group sizes used when rank strength is left on auto. One court, two
// courts, three courts: tight enough that "high" really does mean the top four
// play each other, loose enough that "low" still sorts a club into halves.
export const AUTO_RANK_GROUPS = { high: 4, medium: 8, low: 12 };

/** How score mode turns a night of results into a practice ranking. */
export const RANKING_RULES = ['winRate', 'pointDiff', 'wins'];
export const DEFAULT_RANKING_RULE = 'winRate';

/** Raised when a registration picks a username someone else already holds. */
export class UsernameTakenError extends Error {
  constructor() {
    super('that username is already taken. pick another one.');
    this.name = 'UsernameTakenError';
  }
}

// ---------------------------------------------------------------------------
// Schema
//
// EVERY tenant-owned table carries club_id, and every exported query below
// takes clubId as its FIRST argument. That is deliberate: a call site that
// forgets to pass it throws immediately rather than quietly serving another
// club's rows.
// ---------------------------------------------------------------------------

export async function initDb() {
  await db.batch(
    [
      `CREATE TABLE IF NOT EXISTS clubs (
         id                    TEXT PRIMARY KEY,
         name                  TEXT NOT NULL,
         slug                  TEXT UNIQUE,
         contact_email         TEXT,
         sessions_valid_after  TEXT,
         created_at            TEXT NOT NULL
       )`,
      // One row per club today. Kept as its own table so that named per-admin
      // logins later become extra rows rather than a migration.
      `CREATE TABLE IF NOT EXISTS club_logins (
         id             TEXT PRIMARY KEY,
         club_id        TEXT NOT NULL REFERENCES clubs(id),
         username       TEXT NOT NULL UNIQUE,
         password_hash  TEXT NOT NULL,
         created_at     TEXT NOT NULL
       )`,
      `CREATE TABLE IF NOT EXISTS rosters (
         id          TEXT PRIMARY KEY,
         club_id     TEXT NOT NULL REFERENCES clubs(id),
         name        TEXT NOT NULL,
         created_at  TEXT NOT NULL,
         updated_at  TEXT NOT NULL
       )`,
      `CREATE TABLE IF NOT EXISTS settings (
         club_id  TEXT NOT NULL REFERENCES clubs(id),
         key      TEXT NOT NULL,
         value    TEXT NOT NULL,
         PRIMARY KEY (club_id, key)
       )`,
      // club_id is denormalised here: members are reachable through roster_id,
      // but the rank arithmetic filters by club on every statement and this
      // saves a join in each one.
      `CREATE TABLE IF NOT EXISTS members (
         id          TEXT PRIMARY KEY,
         club_id     TEXT NOT NULL REFERENCES clubs(id),
         roster_id   TEXT NOT NULL REFERENCES rosters(id),
         name        TEXT NOT NULL,
         gender      TEXT NOT NULL CHECK (gender IN ('M','F')),
         rank        INTEGER NOT NULL,
         active      INTEGER NOT NULL DEFAULT 1,
         created_at  TEXT NOT NULL,
         updated_at  TEXT NOT NULL
       )`,
      `CREATE TABLE IF NOT EXISTS sessions (
         id           TEXT PRIMARY KEY,
         club_id      TEXT NOT NULL REFERENCES clubs(id),
         label        TEXT NOT NULL,
         created_at   TEXT NOT NULL,
         instruction  TEXT NOT NULL,
         seed         INTEGER NOT NULL,
         plan_json    TEXT NOT NULL,
         players_json TEXT NOT NULL,
         result_json  TEXT NOT NULL,
         scores_json  TEXT
       )`,
      // club_id leads every index: it is the first thing every query filters on.
      `CREATE INDEX IF NOT EXISTS idx_rosters_club ON rosters(club_id, created_at ASC)`,
      `CREATE INDEX IF NOT EXISTS idx_members_club_roster_gender_rank
         ON members(club_id, roster_id, gender, rank)`,
      `CREATE INDEX IF NOT EXISTS idx_sessions_club_created
         ON sessions(club_id, created_at DESC)`,
    ],
    'write',
  );
}

// ---------------------------------------------------------------------------
// Clubs and logins
// ---------------------------------------------------------------------------

const rowToClub = (r) => ({
  id: r.id,
  name: r.name,
  slug: r.slug,
  contactEmail: r.contact_email,
  sessionsValidAfter: r.sessions_valid_after,
  createdAt: r.created_at,
});

const rowToLogin = (r) => ({
  id: r.id,
  clubId: r.club_id,
  username: r.username,
  passwordHash: r.password_hash,
});

/** Usernames are globally unique and case-insensitive: they resolve the club. */
export const normalizeUsername = (username) => String(username ?? '').trim().toLowerCase();

/** A URL-safe slug, reserved for future path routing. Uniqueness comes from the id suffix. */
function slugFor(name, id) {
  const base = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return `${base || 'club'}-${id.slice(0, 8)}`;
}

/**
 * Register a club: the club itself and its shared login, and nothing else.
 *
 * Deliberately no starter roster. A club that signs in for the first time sees
 * an empty app and names its own first roster, rather than inheriting one
 * called something it did not choose.
 */
export async function createClub({ name, contactEmail, username, passwordHash }) {
  const user = normalizeUsername(username);
  const existing = await getLoginByUsername(user);
  if (existing) throw new UsernameTakenError();

  const tx = await db.transaction('write');
  try {
    const clubId = randomUUID();
    const loginId = randomUUID();
    const ts = now();

    await tx.execute({
      sql: `INSERT INTO clubs (id, name, slug, contact_email, sessions_valid_after, created_at)
            VALUES (?, ?, ?, ?, NULL, ?)`,
      args: [clubId, name.trim(), slugFor(name, clubId), contactEmail?.trim() || null, ts],
    });
    await tx.execute({
      sql: `INSERT INTO club_logins (id, club_id, username, password_hash, created_at)
            VALUES (?, ?, ?, ?, ?)`,
      args: [loginId, clubId, user, passwordHash, ts],
    });
    await tx.commit();
    return { club: await getClub(clubId), loginId };
  } catch (err) {
    await tx.rollback();
    // The UNIQUE index is the real guard -- two simultaneous registrations can
    // both pass the check above and only one can win here.
    if (/UNIQUE constraint failed: club_logins.username/i.test(err.message)) {
      throw new UsernameTakenError();
    }
    throw err;
  }
}

export async function getClub(clubId) {
  const rs = await db.execute({ sql: 'SELECT * FROM clubs WHERE id = ?', args: [clubId] });
  return rs.rows[0] ? rowToClub(rs.rows[0]) : null;
}

export async function getLoginByUsername(username) {
  const rs = await db.execute({
    sql: 'SELECT * FROM club_logins WHERE username = ?',
    args: [normalizeUsername(username)],
  });
  return rs.rows[0] ? rowToLogin(rs.rows[0]) : null;
}

export async function getLogin(clubId, loginId) {
  const rs = await db.execute({
    sql: 'SELECT * FROM club_logins WHERE id = ? AND club_id = ?',
    args: [loginId, clubId],
  });
  return rs.rows[0] ? rowToLogin(rs.rows[0]) : null;
}

/**
 * Change the shared password and sign every device out.
 *
 * With one password shared by all of a club's admins, "sign out everywhere" is
 * the only way to evict a departed admin -- so it is not optional here.
 * Stamping the club invalidates every cookie issued before this moment; the
 * caller re-issues one for whoever is doing the changing.
 */
export async function setPassword(clubId, loginId, passwordHash) {
  const ts = now();
  const tx = await db.transaction('write');
  try {
    const rs = await tx.execute({
      sql: 'UPDATE club_logins SET password_hash = ? WHERE id = ? AND club_id = ?',
      args: [passwordHash, loginId, clubId],
    });
    if (rs.rowsAffected === 0) {
      await tx.rollback();
      return false;
    }
    await tx.execute({
      sql: 'UPDATE clubs SET sessions_valid_after = ? WHERE id = ?',
      args: [ts, clubId],
    });
    await tx.commit();
    return true;
  } catch (err) {
    await tx.rollback();
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Rosters
// ---------------------------------------------------------------------------

const rowToRoster = (r) => ({ id: r.id, name: r.name, createdAt: r.created_at });

export async function listRosters(clubId, tx = db) {
  const rs = await tx.execute({
    sql: 'SELECT * FROM rosters WHERE club_id = ? ORDER BY created_at ASC',
    args: [clubId],
  });
  return rs.rows.map(rowToRoster);
}

export async function getRoster(clubId, id, tx = db) {
  const rs = await tx.execute({
    sql: 'SELECT * FROM rosters WHERE id = ? AND club_id = ?',
    args: [id, clubId],
  });
  return rs.rows[0] ? rowToRoster(rs.rows[0]) : null;
}

/**
 * Create a roster, optionally seeded from an existing one. Copying takes a
 * snapshot: the new roster gets its own player rows, so editing either list
 * afterwards leaves the other untouched.
 */
export async function createRoster(clubId, { name, copyFromRosterId }) {
  const tx = await db.transaction('write');
  try {
    const id = randomUUID();
    const ts = now();
    await tx.execute({
      sql: 'INSERT INTO rosters (id, club_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      args: [id, clubId, name.trim(), ts, ts],
    });

    if (copyFromRosterId) {
      // The source has to belong to the caller's club -- an id alone is not
      // permission to copy someone else's players.
      if (!(await getRoster(clubId, copyFromRosterId, tx))) {
        throw new Error('no such roster to copy from.');
      }
      const source = await tx.execute({
        sql: `SELECT name, gender, rank FROM members
              WHERE club_id = ? AND roster_id = ? AND active = 1
              ORDER BY gender ASC, rank ASC`,
        args: [clubId, copyFromRosterId],
      });
      for (const row of source.rows) {
        await tx.execute({
          sql: `INSERT INTO members (id, club_id, roster_id, name, gender, rank, active, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
          args: [randomUUID(), clubId, id, row.name, row.gender, Number(row.rank), ts, ts],
        });
      }
    }

    await tx.commit();
    return getRoster(clubId, id);
  } catch (err) {
    await tx.rollback();
    throw err;
  }
}

export async function renameRoster(clubId, id, name) {
  const rs = await db.execute({
    sql: 'UPDATE rosters SET name = ?, updated_at = ? WHERE id = ? AND club_id = ?',
    args: [name.trim(), now(), id, clubId],
  });
  return rs.rowsAffected > 0 ? getRoster(clubId, id) : null;
}

/** Delete a roster and its players. The club always keeps at least one. */
export async function deleteRoster(clubId, id) {
  const tx = await db.transaction('write');
  try {
    const rosters = await listRosters(clubId, tx);
    if (!rosters.some((r) => r.id === id)) {
      await tx.rollback();
      return false;
    }
    if (rosters.length <= 1) {
      throw new Error('this is the only roster — create another one before deleting it.');
    }
    await tx.execute({
      sql: 'DELETE FROM members WHERE club_id = ? AND roster_id = ?',
      args: [clubId, id],
    });
    await tx.execute({ sql: 'DELETE FROM rosters WHERE id = ? AND club_id = ?', args: [id, clubId] });
    await tx.commit();
    return true;
  } catch (err) {
    await tx.rollback();
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Members
//
// Ranks are kept SEPARATELY PER ROSTER AND PER GENDER: within one roster the
// men are ranked 1..N and the women 1..M, each list contiguous and
// independent. Every write below scopes its rank arithmetic to one such list,
// inside one club.
// ---------------------------------------------------------------------------

const rowToMember = (r) => ({
  id: r.id,
  rosterId: r.roster_id,
  name: r.name,
  gender: r.gender,
  rank: Number(r.rank),
  active: !!r.active,
});

/** Every active member of every roster in one club. Small data; one fetch serves the app. */
export async function listMembers(clubId, { includeInactive = false } = {}) {
  const rs = await db.execute({
    sql: `SELECT * FROM members
          WHERE club_id = ?${includeInactive ? '' : ' AND active = 1'}
          ORDER BY roster_id ASC, gender ASC, rank ASC`,
    args: [clubId],
  });
  return rs.rows.map(rowToMember);
}

/** Active members of one gender within one roster, best first. */
export async function listByGender(clubId, rosterId, gender, tx = db) {
  const rs = await tx.execute({
    sql: `SELECT * FROM members
          WHERE club_id = ? AND roster_id = ? AND gender = ? AND active = 1
          ORDER BY rank ASC`,
    args: [clubId, rosterId, gender],
  });
  return rs.rows.map(rowToMember);
}

export async function getMember(clubId, id, tx = db) {
  const rs = await tx.execute({
    sql: 'SELECT * FROM members WHERE id = ? AND club_id = ?',
    args: [id, clubId],
  });
  return rs.rows[0] ? rowToMember(rs.rows[0]) : null;
}

async function countActive(clubId, rosterId, gender, tx) {
  const rs = await tx.execute({
    sql: `SELECT COUNT(*) AS n FROM members
          WHERE club_id = ? AND roster_id = ? AND gender = ? AND active = 1`,
    args: [clubId, rosterId, gender],
  });
  return Number(rs.rows[0].n);
}

/**
 * Renumber one club's gender lists to a contiguous 1..N, preserving current
 * order. Scoped to a club and no longer run at boot: sweeping every roster in
 * the database at startup would cost more with each club that registers.
 */
export async function normalizeRanks(clubId) {
  const rosters = await listRosters(clubId);
  const tx = await db.transaction('write');
  try {
    for (const roster of rosters) {
      for (const gender of ['M', 'F']) {
        const members = await listByGender(clubId, roster.id, gender, tx);
        for (const [i, m] of members.entries()) {
          if (m.rank !== i + 1) {
            await tx.execute({
              sql: 'UPDATE members SET rank = ? WHERE id = ? AND club_id = ?',
              args: [i + 1, m.id, clubId],
            });
          }
        }
      }
    }
    await tx.commit();
  } catch (err) {
    await tx.rollback();
    throw err;
  }
}

/**
 * Insert a member at a rank position (1-based) within their roster's own
 * gender list. Everyone at or below that position shifts down. Omit `rank` to
 * append.
 */
export async function createMember(clubId, { rosterId, name, gender, rank }) {
  const tx = await db.transaction('write');
  try {
    if (!(await getRoster(clubId, rosterId, tx))) throw new Error('no such roster.');

    const total = await countActive(clubId, rosterId, gender, tx);
    const position = clamp(rank ?? total + 1, 1, total + 1);
    const ts = now();

    await tx.execute({
      sql: `UPDATE members SET rank = rank + 1, updated_at = ?
            WHERE club_id = ? AND roster_id = ? AND gender = ? AND active = 1 AND rank >= ?`,
      args: [ts, clubId, rosterId, gender, position],
    });

    const id = randomUUID();
    await tx.execute({
      sql: `INSERT INTO members (id, club_id, roster_id, name, gender, rank, active, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      args: [id, clubId, rosterId, name.trim(), gender, position, ts, ts],
    });

    await tx.commit();
    return getMember(clubId, id);
  } catch (err) {
    await tx.rollback();
    throw err;
  }
}

export async function updateMember(clubId, id, { name, gender, rank }) {
  const tx = await db.transaction('write');
  try {
    const existing = await getMember(clubId, id, tx);
    if (!existing) {
      await tx.rollback();
      return null;
    }
    const ts = now();
    const rosterId = existing.rosterId;

    if (name !== undefined) {
      await tx.execute({
        sql: 'UPDATE members SET name = ?, updated_at = ? WHERE id = ? AND club_id = ?',
        args: [name.trim(), ts, id, clubId],
      });
    }

    // Changing gender moves the member between two independently-ranked lists:
    // close the gap in the old one, append to the bottom of the new one.
    if (gender !== undefined && gender !== existing.gender) {
      await tx.execute({
        sql: `UPDATE members SET rank = rank - 1, updated_at = ?
              WHERE club_id = ? AND roster_id = ? AND gender = ? AND active = 1 AND rank > ?`,
        args: [ts, clubId, rosterId, existing.gender, existing.rank],
      });
      const target = (await countActive(clubId, rosterId, gender, tx)) + 1;
      await tx.execute({
        sql: 'UPDATE members SET gender = ?, rank = ?, updated_at = ? WHERE id = ? AND club_id = ?',
        args: [gender, target, ts, id, clubId],
      });
      await tx.commit();
      return getMember(clubId, id);
    }

    if (rank !== undefined && rank !== existing.rank) {
      const target = clamp(rank, 1, await countActive(clubId, rosterId, existing.gender, tx));
      // Close the gap the member leaves, then open one at the target.
      await tx.execute({
        sql: `UPDATE members SET rank = rank - 1, updated_at = ?
              WHERE club_id = ? AND roster_id = ? AND gender = ? AND active = 1 AND rank > ?`,
        args: [ts, clubId, rosterId, existing.gender, existing.rank],
      });
      await tx.execute({
        sql: `UPDATE members SET rank = rank + 1, updated_at = ?
              WHERE club_id = ? AND roster_id = ? AND gender = ? AND active = 1 AND rank >= ?`,
        args: [ts, clubId, rosterId, existing.gender, target],
      });
      await tx.execute({
        sql: 'UPDATE members SET rank = ?, updated_at = ? WHERE id = ? AND club_id = ?',
        args: [target, ts, id, clubId],
      });
    }

    await tx.commit();
    return getMember(clubId, id);
  } catch (err) {
    await tx.rollback();
    throw err;
  }
}

/** Soft delete, so saved sessions that reference this player stay readable. */
export async function deleteMember(clubId, id) {
  const tx = await db.transaction('write');
  try {
    const existing = await getMember(clubId, id, tx);
    if (!existing) {
      await tx.rollback();
      return false;
    }
    const ts = now();
    await tx.execute({
      sql: 'UPDATE members SET active = 0, updated_at = ? WHERE id = ? AND club_id = ?',
      args: [ts, id, clubId],
    });
    await tx.execute({
      sql: `UPDATE members SET rank = rank - 1, updated_at = ?
            WHERE club_id = ? AND roster_id = ? AND gender = ? AND active = 1 AND rank > ?`,
      args: [ts, clubId, existing.rosterId, existing.gender, existing.rank],
    });
    await tx.commit();
    return true;
  } catch (err) {
    await tx.rollback();
    throw err;
  }
}

/**
 * Rewrite one gender list's ordering from a full list of member IDs, best
 * first. One transaction, so ranks are never observed half-updated. This is
 * what the drag-and-drop roster list calls when a row is dropped.
 */
export async function reorderMembers(clubId, rosterId, gender, orderedIds) {
  const tx = await db.transaction('write');
  try {
    // listByGender is club-scoped, so an id from another club fails the
    // membership check below rather than being reordered.
    const active = await listByGender(clubId, rosterId, gender, tx);
    const activeIds = new Set(active.map((m) => m.id));

    if (orderedIds.length !== active.length || !orderedIds.every((id) => activeIds.has(id))) {
      throw new Error('the reorder list must contain every member of that list exactly once.');
    }
    if (new Set(orderedIds).size !== orderedIds.length) {
      throw new Error('the reorder list contains duplicates.');
    }

    const ts = now();
    // Two passes via a negative offset so ranks never collide mid-update.
    for (const [i, id] of orderedIds.entries()) {
      await tx.execute({
        sql: 'UPDATE members SET rank = ?, updated_at = ? WHERE id = ? AND club_id = ?',
        args: [-(i + 1), ts, id, clubId],
      });
    }
    for (const [i, id] of orderedIds.entries()) {
      await tx.execute({
        sql: 'UPDATE members SET rank = ?, updated_at = ? WHERE id = ? AND club_id = ?',
        args: [i + 1, ts, id, clubId],
      });
    }

    await tx.commit();
    return listMembers(clubId);
  } catch (err) {
    await tx.rollback();
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Settings
//
// A tiny per-club key/value table. The club NAME is not in here: it is tenant
// identity now and lives on clubs.name. The settings page still edits it.
// ---------------------------------------------------------------------------

export async function getSettings(clubId) {
  const [club, rs] = await Promise.all([
    getClub(clubId),
    db.execute({ sql: 'SELECT key, value FROM settings WHERE club_id = ?', args: [clubId] }),
  ]);
  const raw = Object.fromEntries(rs.rows.map((r) => [r.key, r.value]));

  const custom = {
    high: Number(raw.rank_group_high),
    medium: Number(raw.rank_group_medium),
    low: Number(raw.rank_group_low),
  };
  const usable =
    raw.rank_strength_mode === 'custom' && Object.values(custom).every(Number.isInteger);

  return {
    clubName: club?.name ?? '',
    rankStrength: {
      mode: usable ? 'custom' : 'auto',
      groups: usable ? custom : { ...AUTO_RANK_GROUPS },
      // What auto would pick, so the settings page can show it while auto is on.
      autoGroups: { ...AUTO_RANK_GROUPS },
    },
    scoreRanking: RANKING_RULES.includes(raw.score_ranking)
      ? raw.score_ranking
      : DEFAULT_RANKING_RULE,
  };
}

export async function saveSettings(clubId, { clubName, rankStrength, scoreRanking }) {
  const entries = [];
  if (scoreRanking !== undefined) entries.push(['score_ranking', scoreRanking]);
  if (rankStrength !== undefined) {
    entries.push(['rank_strength_mode', rankStrength.mode]);
    if (rankStrength.mode === 'custom') {
      entries.push(['rank_group_high', String(rankStrength.groups.high)]);
      entries.push(['rank_group_medium', String(rankStrength.groups.medium)]);
      entries.push(['rank_group_low', String(rankStrength.groups.low)]);
    }
  }

  const tx = await db.transaction('write');
  try {
    if (clubName !== undefined) {
      await tx.execute({
        sql: 'UPDATE clubs SET name = ? WHERE id = ?',
        args: [clubName.trim(), clubId],
      });
    }
    for (const [key, value] of entries) {
      await tx.execute({
        sql: `INSERT INTO settings (club_id, key, value) VALUES (?, ?, ?)
              ON CONFLICT(club_id, key) DO UPDATE SET value = excluded.value`,
        args: [clubId, key, value],
      });
    }
    await tx.commit();
  } catch (err) {
    await tx.rollback();
    throw err;
  }
  return getSettings(clubId);
}

// ---------------------------------------------------------------------------
// Saved sessions (past weeks' matchups)
// ---------------------------------------------------------------------------

export async function saveSession(clubId, { label, instruction, seed, plan, players, result, scores }) {
  const id = randomUUID();
  await db.execute({
    sql: `INSERT INTO sessions (id, club_id, label, created_at, instruction, seed, plan_json, players_json, result_json, scores_json)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      id,
      clubId,
      label,
      now(),
      instruction,
      seed,
      JSON.stringify(plan),
      JSON.stringify(players),
      JSON.stringify(result),
      scores ? JSON.stringify(scores) : null,
    ],
  });
  return getSession(clubId, id);
}

export async function listSessions(clubId, { limit = 50 } = {}) {
  const rs = await db.execute({
    sql: `SELECT id, label, created_at, instruction, scores_json
          FROM sessions WHERE club_id = ? ORDER BY created_at DESC LIMIT ?`,
    args: [clubId, limit],
  });
  return rs.rows.map((r) => ({
    id: r.id,
    label: r.label,
    createdAt: r.created_at,
    instruction: r.instruction,
    scored: !!r.scores_json,
  }));
}

export async function getSession(clubId, id) {
  const rs = await db.execute({
    sql: 'SELECT * FROM sessions WHERE id = ? AND club_id = ?',
    args: [id, clubId],
  });
  const row = rs.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    label: row.label,
    createdAt: row.created_at,
    instruction: row.instruction,
    seed: Number(row.seed),
    plan: JSON.parse(row.plan_json),
    players: JSON.parse(row.players_json),
    result: JSON.parse(row.result_json),
    scores: row.scores_json ? JSON.parse(row.scores_json) : null,
  };
}

export async function deleteSession(clubId, id) {
  const rs = await db.execute({
    sql: 'DELETE FROM sessions WHERE id = ? AND club_id = ?',
    args: [id, clubId],
  });
  return rs.rowsAffected > 0;
}
