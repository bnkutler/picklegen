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

/** Create the schema and repair rank numbering. Call once at startup. */
export async function initDb() {
  await db.batch(
    [
      `CREATE TABLE IF NOT EXISTS members (
         id          TEXT PRIMARY KEY,
         name        TEXT NOT NULL,
         gender      TEXT NOT NULL CHECK (gender IN ('M','F')),
         rank        INTEGER NOT NULL,
         active      INTEGER NOT NULL DEFAULT 1,
         created_at  TEXT NOT NULL,
         updated_at  TEXT NOT NULL
       )`,
      `CREATE INDEX IF NOT EXISTS idx_members_gender_rank ON members(gender, rank)`,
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
  await normalizeRanks();
}

// ---------------------------------------------------------------------------
// Roster
//
// Ranks are kept SEPARATELY PER GENDER: the men are ranked 1..N and the women
// 1..M, each list contiguous and independent. Every write below scopes its
// rank arithmetic to one gender.
// ---------------------------------------------------------------------------

const rowToMember = (r) => ({
  id: r.id,
  name: r.name,
  gender: r.gender,
  rank: Number(r.rank),
  active: !!r.active,
});

export async function listMembers({ includeInactive = false } = {}) {
  const sql = includeInactive
    ? 'SELECT * FROM members ORDER BY gender ASC, rank ASC'
    : 'SELECT * FROM members WHERE active = 1 ORDER BY gender ASC, rank ASC';
  const rs = await db.execute(sql);
  return rs.rows.map(rowToMember);
}

/** Active members of one gender, best first. */
export async function listByGender(gender, tx = db) {
  const rs = await tx.execute({
    sql: 'SELECT * FROM members WHERE active = 1 AND gender = ? ORDER BY rank ASC',
    args: [gender],
  });
  return rs.rows.map(rowToMember);
}

export async function getMember(id, tx = db) {
  const rs = await tx.execute({ sql: 'SELECT * FROM members WHERE id = ?', args: [id] });
  return rs.rows[0] ? rowToMember(rs.rows[0]) : null;
}

async function countActive(gender, tx) {
  const rs = await tx.execute({
    sql: 'SELECT COUNT(*) AS n FROM members WHERE active = 1 AND gender = ?',
    args: [gender],
  });
  return Number(rs.rows[0].n);
}

/**
 * Renumber one gender's list to a contiguous 1..N, preserving current order.
 * Runs at startup so hand-edited or partially-migrated data lands consistent
 * rather than failing silently later.
 */
export async function normalizeRanks() {
  const tx = await db.transaction('write');
  try {
    for (const gender of ['M', 'F']) {
      const members = await listByGender(gender, tx);
      for (const [i, m] of members.entries()) {
        if (m.rank !== i + 1) {
          await tx.execute({ sql: 'UPDATE members SET rank = ? WHERE id = ?', args: [i + 1, m.id] });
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
 * Insert a member at a rank position (1-based) within their own gender's list.
 * Everyone at or below that position shifts down. Omit `rank` to append.
 */
export async function createMember({ name, gender, rank }) {
  const tx = await db.transaction('write');
  try {
    const total = await countActive(gender, tx);
    const position = clamp(rank ?? total + 1, 1, total + 1);
    const ts = now();

    await tx.execute({
      sql: 'UPDATE members SET rank = rank + 1, updated_at = ? WHERE active = 1 AND gender = ? AND rank >= ?',
      args: [ts, gender, position],
    });

    const id = randomUUID();
    await tx.execute({
      sql: `INSERT INTO members (id, name, gender, rank, active, created_at, updated_at)
            VALUES (?, ?, ?, ?, 1, ?, ?)`,
      args: [id, name.trim(), gender, position, ts, ts],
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
        sql: 'UPDATE members SET rank = rank - 1, updated_at = ? WHERE active = 1 AND gender = ? AND rank > ?',
        args: [ts, existing.gender, existing.rank],
      });
      const target = (await countActive(gender, tx)) + 1;
      await tx.execute({
        sql: 'UPDATE members SET gender = ?, rank = ?, updated_at = ? WHERE id = ?',
        args: [gender, target, ts, id],
      });
      await tx.commit();
      return getMember(id);
    }

    if (rank !== undefined && rank !== existing.rank) {
      const target = clamp(rank, 1, await countActive(existing.gender, tx));
      // Close the gap the member leaves, then open one at the target.
      await tx.execute({
        sql: 'UPDATE members SET rank = rank - 1, updated_at = ? WHERE active = 1 AND gender = ? AND rank > ?',
        args: [ts, existing.gender, existing.rank],
      });
      await tx.execute({
        sql: 'UPDATE members SET rank = rank + 1, updated_at = ? WHERE active = 1 AND gender = ? AND rank >= ?',
        args: [ts, existing.gender, target],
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
      sql: 'UPDATE members SET rank = rank - 1, updated_at = ? WHERE active = 1 AND gender = ? AND rank > ?',
      args: [ts, existing.gender, existing.rank],
    });
    await tx.commit();
    return true;
  } catch (err) {
    await tx.rollback();
    throw err;
  }
}

/**
 * Rewrite one gender's ordering from a full list of member IDs, best first.
 * One transaction, so ranks are never observed half-updated. This is what the
 * drag-and-drop roster list calls when a row is dropped.
 */
export async function reorderMembers(gender, orderedIds) {
  const tx = await db.transaction('write');
  try {
    const active = await listByGender(gender, tx);
    const activeIds = new Set(active.map((m) => m.id));

    if (orderedIds.length !== active.length || !orderedIds.every((id) => activeIds.has(id))) {
      throw new Error('the reorder list must contain every member of that gender exactly once.');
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
// Saved sessions (past weeks' matchups)
// ---------------------------------------------------------------------------

export async function saveSession({ label, instruction, seed, plan, players, result }) {
  const id = randomUUID();
  await db.execute({
    sql: `INSERT INTO sessions (id, label, created_at, instruction, seed, plan_json, players_json, result_json)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      id,
      label,
      now(),
      instruction,
      seed,
      JSON.stringify(plan),
      JSON.stringify(players),
      JSON.stringify(result),
    ],
  });
  return getSession(id);
}

export async function listSessions({ limit = 50 } = {}) {
  const rs = await db.execute({
    sql: 'SELECT id, label, created_at, instruction FROM sessions ORDER BY created_at DESC LIMIT ?',
    args: [limit],
  });
  return rs.rows.map((r) => ({
    id: r.id,
    label: r.label,
    createdAt: r.created_at,
    instruction: r.instruction,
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
  };
}

export async function deleteSession(id) {
  const rs = await db.execute({ sql: 'DELETE FROM sessions WHERE id = ?', args: [id] });
  return rs.rowsAffected > 0;
}
