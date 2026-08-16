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

export const DEFAULT_CLUB_NAME = 'wisconsin pickleball club';
export const DEFAULT_ROSTER_NAME = 'club roster';

// Rank-group sizes used when rank strength is left on auto. One court, two
// courts, three courts: tight enough that "high" really does mean the top four
// play each other, loose enough that "low" still sorts a club into halves.
export const AUTO_RANK_GROUPS = { high: 4, medium: 8, low: 12 };

/** How score mode turns a night of results into a practice ranking. */
export const RANKING_RULES = ['winRate', 'pointDiff', 'wins'];
export const DEFAULT_RANKING_RULE = 'winRate';

/** Create the schema, migrate older data forward, and repair rank numbering. */
export async function initDb() {
  await db.batch(
    [
      `CREATE TABLE IF NOT EXISTS rosters (
         id          TEXT PRIMARY KEY,
         name        TEXT NOT NULL,
         created_at  TEXT NOT NULL,
         updated_at  TEXT NOT NULL
       )`,
      `CREATE TABLE IF NOT EXISTS settings (
         key    TEXT PRIMARY KEY,
         value  TEXT NOT NULL
       )`,
      `CREATE TABLE IF NOT EXISTS members (
         id          TEXT PRIMARY KEY,
         roster_id   TEXT,
         name        TEXT NOT NULL,
         gender      TEXT NOT NULL CHECK (gender IN ('M','F')),
         rank        INTEGER NOT NULL,
         active      INTEGER NOT NULL DEFAULT 1,
         created_at  TEXT NOT NULL,
         updated_at  TEXT NOT NULL
       )`,
      `CREATE TABLE IF NOT EXISTS sessions (
         id           TEXT PRIMARY KEY,
         label        TEXT NOT NULL,
         created_at   TEXT NOT NULL,
         instruction  TEXT NOT NULL,
         seed         INTEGER NOT NULL,
         plan_json    TEXT NOT NULL,
         players_json TEXT NOT NULL,
         result_json  TEXT NOT NULL
       )`,
      `CREATE INDEX IF NOT EXISTS idx_sessions_created ON sessions(created_at DESC)`,
    ],
    'write',
  );

  // Databases created before rosters existed have a members table without the
  // column, and CREATE TABLE IF NOT EXISTS won't add it.
  await addColumnIfMissing('members', 'roster_id', 'roster_id TEXT');
  // Scores arrived after sessions did, so older rows simply have none.
  await addColumnIfMissing('sessions', 'scores_json', 'scores_json TEXT');
  await db.execute(
    `CREATE INDEX IF NOT EXISTS idx_members_roster_gender_rank
       ON members(roster_id, gender, rank)`,
  );

  await ensureDefaultRoster();
  await normalizeRanks();
}

async function addColumnIfMissing(table, column, ddl) {
  const rs = await db.execute(`PRAGMA table_info(${table})`);
  if (!rs.rows.some((r) => r.name === column)) {
    await db.execute(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  }
}

/**
 * There is always at least one roster, and no member is ever orphaned. On the
 * first boot after the multi-roster change, every existing player lands in one
 * roster together -- which is exactly the single list they were before.
 */
async function ensureDefaultRoster() {
  const existing = await db.execute('SELECT id FROM rosters ORDER BY created_at ASC LIMIT 1');
  let rosterId = existing.rows[0]?.id;

  if (!rosterId) {
    rosterId = randomUUID();
    const ts = now();
    await db.execute({
      sql: 'INSERT INTO rosters (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)',
      args: [rosterId, DEFAULT_ROSTER_NAME, ts, ts],
    });
  }

  await db.execute({
    sql: "UPDATE members SET roster_id = ? WHERE roster_id IS NULL OR roster_id = ''",
    args: [rosterId],
  });
}

// ---------------------------------------------------------------------------
// Rosters
// ---------------------------------------------------------------------------

const rowToRoster = (r) => ({ id: r.id, name: r.name, createdAt: r.created_at });

export async function listRosters(tx = db) {
  const rs = await tx.execute('SELECT * FROM rosters ORDER BY created_at ASC');
  return rs.rows.map(rowToRoster);
}

export async function getRoster(id, tx = db) {
  const rs = await tx.execute({ sql: 'SELECT * FROM rosters WHERE id = ?', args: [id] });
  return rs.rows[0] ? rowToRoster(rs.rows[0]) : null;
}

/**
 * Create a roster, optionally seeded from an existing one. Copying takes a
 * snapshot: the new roster gets its own player rows, so editing either list
 * afterwards leaves the other untouched.
 */
export async function createRoster({ name, copyFromRosterId }) {
  const tx = await db.transaction('write');
  try {
    const id = randomUUID();
    const ts = now();
    await tx.execute({
      sql: 'INSERT INTO rosters (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)',
      args: [id, name.trim(), ts, ts],
    });

    if (copyFromRosterId) {
      const source = await tx.execute({
        sql: `SELECT name, gender, rank FROM members
              WHERE roster_id = ? AND active = 1
              ORDER BY gender ASC, rank ASC`,
        args: [copyFromRosterId],
      });
      for (const row of source.rows) {
        await tx.execute({
          sql: `INSERT INTO members (id, roster_id, name, gender, rank, active, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
          args: [randomUUID(), id, row.name, row.gender, Number(row.rank), ts, ts],
        });
      }
    }

    await tx.commit();
    return getRoster(id);
  } catch (err) {
    await tx.rollback();
    throw err;
  }
}

export async function renameRoster(id, name) {
  const rs = await db.execute({
    sql: 'UPDATE rosters SET name = ?, updated_at = ? WHERE id = ?',
    args: [name.trim(), now(), id],
  });
  return rs.rowsAffected > 0 ? getRoster(id) : null;
}

/** Delete a roster and its players. The club always keeps at least one. */
export async function deleteRoster(id) {
  const tx = await db.transaction('write');
  try {
    const rosters = await listRosters(tx);
    if (!rosters.some((r) => r.id === id)) {
      await tx.rollback();
      return false;
    }
    if (rosters.length <= 1) {
      throw new Error('this is the only roster — create another one before deleting it.');
    }
    await tx.execute({ sql: 'DELETE FROM members WHERE roster_id = ?', args: [id] });
    await tx.execute({ sql: 'DELETE FROM rosters WHERE id = ?', args: [id] });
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
// independent. Every write below scopes its rank arithmetic to one such list.
// ---------------------------------------------------------------------------

const rowToMember = (r) => ({
  id: r.id,
  rosterId: r.roster_id,
  name: r.name,
  gender: r.gender,
  rank: Number(r.rank),
  active: !!r.active,
});

/** Every active member of every roster. Small data; one fetch serves the app. */
export async function listMembers({ includeInactive = false } = {}) {
  const sql = includeInactive
    ? 'SELECT * FROM members ORDER BY roster_id ASC, gender ASC, rank ASC'
    : 'SELECT * FROM members WHERE active = 1 ORDER BY roster_id ASC, gender ASC, rank ASC';
  const rs = await db.execute(sql);
  return rs.rows.map(rowToMember);
}

/** Active members of one gender within one roster, best first. */
export async function listByGender(rosterId, gender, tx = db) {
  const rs = await tx.execute({
    sql: 'SELECT * FROM members WHERE active = 1 AND roster_id = ? AND gender = ? ORDER BY rank ASC',
    args: [rosterId, gender],
  });
  return rs.rows.map(rowToMember);
}

export async function getMember(id, tx = db) {
  const rs = await tx.execute({ sql: 'SELECT * FROM members WHERE id = ?', args: [id] });
  return rs.rows[0] ? rowToMember(rs.rows[0]) : null;
}

async function countActive(rosterId, gender, tx) {
  const rs = await tx.execute({
    sql: 'SELECT COUNT(*) AS n FROM members WHERE active = 1 AND roster_id = ? AND gender = ?',
    args: [rosterId, gender],
  });
  return Number(rs.rows[0].n);
}

/**
 * Renumber every roster's gender lists to a contiguous 1..N, preserving
 * current order. Runs at startup so hand-edited, copied or partially-migrated
 * data lands consistent rather than failing silently later.
 */
export async function normalizeRanks() {
  const rosters = await listRosters();
  const tx = await db.transaction('write');
  try {
    for (const roster of rosters) {
      for (const gender of ['M', 'F']) {
        const members = await listByGender(roster.id, gender, tx);
        for (const [i, m] of members.entries()) {
          if (m.rank !== i + 1) {
            await tx.execute({
              sql: 'UPDATE members SET rank = ? WHERE id = ?',
              args: [i + 1, m.id],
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
export async function createMember({ rosterId, name, gender, rank }) {
  const tx = await db.transaction('write');
  try {
    const total = await countActive(rosterId, gender, tx);
    const position = clamp(rank ?? total + 1, 1, total + 1);
    const ts = now();

    await tx.execute({
      sql: `UPDATE members SET rank = rank + 1, updated_at = ?
            WHERE active = 1 AND roster_id = ? AND gender = ? AND rank >= ?`,
      args: [ts, rosterId, gender, position],
    });

    const id = randomUUID();
    await tx.execute({
      sql: `INSERT INTO members (id, roster_id, name, gender, rank, active, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
      args: [id, rosterId, name.trim(), gender, position, ts, ts],
    });

    await tx.commit();
    return getMember(id);
  } catch (err) {
    await tx.rollback();
    throw err;
  }
}

export async function updateMember(id, { name, gender, rank }) {
  const tx = await db.transaction('write');
  try {
    const existing = await getMember(id, tx);
    if (!existing) {
      await tx.rollback();
      return null;
    }
    const ts = now();
    const rosterId = existing.rosterId;

    if (name !== undefined) {
      await tx.execute({
        sql: 'UPDATE members SET name = ?, updated_at = ? WHERE id = ?',
        args: [name.trim(), ts, id],
      });
    }

    // Changing gender moves the member between two independently-ranked lists:
    // close the gap in the old one, append to the bottom of the new one.
    if (gender !== undefined && gender !== existing.gender) {
      await tx.execute({
        sql: `UPDATE members SET rank = rank - 1, updated_at = ?
              WHERE active = 1 AND roster_id = ? AND gender = ? AND rank > ?`,
        args: [ts, rosterId, existing.gender, existing.rank],
      });
      const target = (await countActive(rosterId, gender, tx)) + 1;
      await tx.execute({
        sql: 'UPDATE members SET gender = ?, rank = ?, updated_at = ? WHERE id = ?',
        args: [gender, target, ts, id],
      });
      await tx.commit();
      return getMember(id);
    }

    if (rank !== undefined && rank !== existing.rank) {
      const target = clamp(rank, 1, await countActive(rosterId, existing.gender, tx));
      // Close the gap the member leaves, then open one at the target.
      await tx.execute({
        sql: `UPDATE members SET rank = rank - 1, updated_at = ?
              WHERE active = 1 AND roster_id = ? AND gender = ? AND rank > ?`,
        args: [ts, rosterId, existing.gender, existing.rank],
      });
      await tx.execute({
        sql: `UPDATE members SET rank = rank + 1, updated_at = ?
              WHERE active = 1 AND roster_id = ? AND gender = ? AND rank >= ?`,
        args: [ts, rosterId, existing.gender, target],
      });
      await tx.execute({
        sql: 'UPDATE members SET rank = ?, updated_at = ? WHERE id = ?',
        args: [target, ts, id],
      });
    }

    await tx.commit();
    return getMember(id);
  } catch (err) {
    await tx.rollback();
    throw err;
  }
}

/** Soft delete, so saved sessions that reference this player stay readable. */
export async function deleteMember(id) {
  const tx = await db.transaction('write');
  try {
    const existing = await getMember(id, tx);
    if (!existing) {
      await tx.rollback();
      return false;
    }
    const ts = now();
    await tx.execute({
      sql: 'UPDATE members SET active = 0, updated_at = ? WHERE id = ?',
      args: [ts, id],
    });
    await tx.execute({
      sql: `UPDATE members SET rank = rank - 1, updated_at = ?
            WHERE active = 1 AND roster_id = ? AND gender = ? AND rank > ?`,
      args: [ts, existing.rosterId, existing.gender, existing.rank],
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
export async function reorderMembers(rosterId, gender, orderedIds) {
  const tx = await db.transaction('write');
  try {
    const active = await listByGender(rosterId, gender, tx);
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
        sql: 'UPDATE members SET rank = ?, updated_at = ? WHERE id = ?',
        args: [-(i + 1), ts, id],
      });
    }
    for (const [i, id] of orderedIds.entries()) {
      await tx.execute({
        sql: 'UPDATE members SET rank = ?, updated_at = ? WHERE id = ?',
        args: [i + 1, ts, id],
      });
    }

    await tx.commit();
    return listMembers();
  } catch (err) {
    await tx.rollback();
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Settings
//
// A tiny key/value table. Club-wide preferences only -- there is one shared
// admin login, so there is nothing per-user to keep.
// ---------------------------------------------------------------------------

export async function getSettings() {
  const rs = await db.execute('SELECT key, value FROM settings');
  const raw = Object.fromEntries(rs.rows.map((r) => [r.key, r.value]));

  const custom = {
    high: Number(raw.rank_group_high),
    medium: Number(raw.rank_group_medium),
    low: Number(raw.rank_group_low),
  };
  const usable =
    raw.rank_strength_mode === 'custom' && Object.values(custom).every(Number.isInteger);

  return {
    clubName: raw.club_name?.trim() || DEFAULT_CLUB_NAME,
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

export async function saveSettings({ clubName, rankStrength, scoreRanking }) {
  const entries = [];
  if (clubName !== undefined) entries.push(['club_name', clubName.trim()]);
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
    for (const [key, value] of entries) {
      await tx.execute({
        sql: `INSERT INTO settings (key, value) VALUES (?, ?)
              ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        args: [key, value],
      });
    }
    await tx.commit();
  } catch (err) {
    await tx.rollback();
    throw err;
  }
  return getSettings();
}

// ---------------------------------------------------------------------------
// Saved sessions (past weeks' matchups)
// ---------------------------------------------------------------------------

export async function saveSession({ label, instruction, seed, plan, players, result, scores }) {
  const id = randomUUID();
  await db.execute({
    sql: `INSERT INTO sessions (id, label, created_at, instruction, seed, plan_json, players_json, result_json, scores_json)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      id,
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
  return getSession(id);
}

export async function listSessions({ limit = 50 } = {}) {
  const rs = await db.execute({
    sql: `SELECT id, label, created_at, instruction, scores_json
          FROM sessions ORDER BY created_at DESC LIMIT ?`,
    args: [limit],
  });
  return rs.rows.map((r) => ({
    id: r.id,
    label: r.label,
    createdAt: r.created_at,
    instruction: r.instruction,
    scored: !!r.scores_json,
  }));
}

export async function getSession(id) {
  const rs = await db.execute({ sql: 'SELECT * FROM sessions WHERE id = ?', args: [id] });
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

export async function deleteSession(id) {
  const rs = await db.execute({ sql: 'DELETE FROM sessions WHERE id = ?', args: [id] });
  return rs.rowsAffected > 0;
}
