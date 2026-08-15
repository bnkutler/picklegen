import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

const DB_PATH = process.env.DATABASE_PATH || './data/picklegen.db';

mkdirSync(dirname(DB_PATH), { recursive: true });

export const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS members (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    gender      TEXT NOT NULL CHECK (gender IN ('M','F')),
    rank        INTEGER NOT NULL,
    active      INTEGER NOT NULL DEFAULT 1,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_members_rank ON members(rank);

  CREATE TABLE IF NOT EXISTS sessions (
    id           TEXT PRIMARY KEY,
    label        TEXT NOT NULL,
    created_at   TEXT NOT NULL,
    instruction  TEXT NOT NULL,
    seed         INTEGER NOT NULL,
    plan_json    TEXT NOT NULL,
    players_json TEXT NOT NULL,
    result_json  TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_sessions_created ON sessions(created_at DESC);
`);

db.exec('CREATE INDEX IF NOT EXISTS idx_members_gender_rank ON members(gender, rank);');

const now = () => new Date().toISOString();

// ---------------------------------------------------------------------------
// Roster
//
// Ranks are kept SEPARATELY PER GENDER: the men are ranked 1..N and the women
// are ranked 1..M, each list contiguous and independent. Every write below
// therefore scopes its rank arithmetic to one gender.
// ---------------------------------------------------------------------------

const rowToMember = (r) => ({
  id: r.id,
  name: r.name,
  gender: r.gender,
  rank: r.rank,
  active: !!r.active,
});

export function listMembers({ includeInactive = false } = {}) {
  const sql = includeInactive
    ? 'SELECT * FROM members ORDER BY gender ASC, rank ASC'
    : 'SELECT * FROM members WHERE active = 1 ORDER BY gender ASC, rank ASC';
  return db.prepare(sql).all().map(rowToMember);
}

/** Active members of one gender, best first. */
export function listByGender(gender) {
  return db
    .prepare('SELECT * FROM members WHERE active = 1 AND gender = ? ORDER BY rank ASC')
    .all(gender)
    .map(rowToMember);
}

const countActive = (gender) =>
  db.prepare('SELECT COUNT(*) AS n FROM members WHERE active = 1 AND gender = ?').get(gender).n;

/**
 * Renumber one gender's list to a contiguous 1..N, preserving current order.
 * Runs at startup so a database written before ranks were split per gender
 * (or any hand-edited data) lands in a consistent state instead of failing
 * silently later.
 */
const normalizeGender = db.transaction((gender) => {
  const members = listByGender(gender);
  const stmt = db.prepare('UPDATE members SET rank = ? WHERE id = ?');
  members.forEach((m, i) => {
    if (m.rank !== i + 1) stmt.run(i + 1, m.id);
  });
});

export const normalizeRanks = db.transaction(() => {
  normalizeGender('M');
  normalizeGender('F');
});

export function getMember(id) {
  const row = db.prepare('SELECT * FROM members WHERE id = ?').get(id);
  return row ? rowToMember(row) : null;
}

/**
 * Insert a member at a rank position (1-based) within their own gender's list.
 * Everyone at or below that position in that list shifts down. Omit `rank` to
 * append to the bottom.
 */
export const createMember = db.transaction(({ name, gender, rank }) => {
  const total = countActive(gender);
  const position = clamp(rank ?? total + 1, 1, total + 1);

  db.prepare(
    'UPDATE members SET rank = rank + 1, updated_at = ? WHERE active = 1 AND gender = ? AND rank >= ?',
  ).run(now(), gender, position);

  const id = randomUUID();
  db.prepare(
    `INSERT INTO members (id, name, gender, rank, active, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, ?, ?)`,
  ).run(id, name.trim(), gender, position, now(), now());

  return getMember(id);
});

export const updateMember = db.transaction((id, { name, gender, rank }) => {
  const existing = getMember(id);
  if (!existing) return null;

  if (name !== undefined) {
    db.prepare('UPDATE members SET name = ?, updated_at = ? WHERE id = ?').run(
      name.trim(),
      now(),
      id,
    );
  }

  // Changing gender moves the member between two independently-ranked lists:
  // close the gap in the old one, append to the bottom of the new one.
  if (gender !== undefined && gender !== existing.gender) {
    db.prepare(
      'UPDATE members SET rank = rank - 1, updated_at = ? WHERE active = 1 AND gender = ? AND rank > ?',
    ).run(now(), existing.gender, existing.rank);

    const target = countActive(gender) + 1;
    db.prepare('UPDATE members SET gender = ?, rank = ?, updated_at = ? WHERE id = ?').run(
      gender,
      target,
      now(),
      id,
    );
    return getMember(id);
  }

  if (rank !== undefined && rank !== existing.rank) {
    const target = clamp(rank, 1, countActive(existing.gender));
    // Close the gap the member leaves, then open one at the target.
    db.prepare(
      'UPDATE members SET rank = rank - 1, updated_at = ? WHERE active = 1 AND gender = ? AND rank > ?',
    ).run(now(), existing.gender, existing.rank);
    db.prepare(
      'UPDATE members SET rank = rank + 1, updated_at = ? WHERE active = 1 AND gender = ? AND rank >= ?',
    ).run(now(), existing.gender, target);
    db.prepare('UPDATE members SET rank = ?, updated_at = ? WHERE id = ?').run(target, now(), id);
  }

  return getMember(id);
});

/** Soft delete, so saved sessions that reference this player stay readable. */
export const deleteMember = db.transaction((id) => {
  const existing = getMember(id);
  if (!existing) return false;
  db.prepare('UPDATE members SET active = 0, updated_at = ? WHERE id = ?').run(now(), id);
  db.prepare(
    'UPDATE members SET rank = rank - 1, updated_at = ? WHERE active = 1 AND gender = ? AND rank > ?',
  ).run(now(), existing.gender, existing.rank);
  return true;
});

/**
 * Rewrite one gender's ordering from a full list of member IDs, best first.
 * One transaction, so ranks are never observed half-updated. This is what the
 * drag-and-drop roster list calls when a tile is dropped.
 */
export const reorderMembers = db.transaction((gender, orderedIds) => {
  const active = listByGender(gender);
  const activeIds = new Set(active.map((m) => m.id));

  if (orderedIds.length !== active.length || !orderedIds.every((id) => activeIds.has(id))) {
    throw new Error('the reorder list must contain every member of that gender exactly once.');
  }
  if (new Set(orderedIds).size !== orderedIds.length) {
    throw new Error('the reorder list contains duplicates.');
  }

  const stmt = db.prepare('UPDATE members SET rank = ?, updated_at = ? WHERE id = ?');
  const ts = now();
  // Two passes via a negative offset so ranks never collide mid-update.
  orderedIds.forEach((id, i) => stmt.run(-(i + 1), ts, id));
  orderedIds.forEach((id, i) => stmt.run(i + 1, ts, id));

  return listMembers();
});

// ---------------------------------------------------------------------------
// Saved sessions (past weeks' matchups)
// ---------------------------------------------------------------------------

export function saveSession({ label, instruction, seed, plan, players, result }) {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO sessions (id, label, created_at, instruction, seed, plan_json, players_json, result_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    label,
    now(),
    instruction,
    seed,
    JSON.stringify(plan),
    JSON.stringify(players),
    JSON.stringify(result),
  );
  return getSession(id);
}

export function listSessions({ limit = 50 } = {}) {
  return db
    .prepare('SELECT id, label, created_at, instruction FROM sessions ORDER BY created_at DESC LIMIT ?')
    .all(limit)
    .map((r) => ({
      id: r.id,
      label: r.label,
      createdAt: r.created_at,
      instruction: r.instruction,
    }));
}

export function getSession(id) {
  const row = db.prepare('SELECT * FROM sessions WHERE id = ?').get(id);
  if (!row) return null;
  return {
    id: row.id,
    label: row.label,
    createdAt: row.created_at,
    instruction: row.instruction,
    seed: row.seed,
    plan: JSON.parse(row.plan_json),
    players: JSON.parse(row.players_json),
    result: JSON.parse(row.result_json),
  };
}

export function deleteSession(id) {
  return db.prepare('DELETE FROM sessions WHERE id = ?').run(id).changes > 0;
}

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

// Ranks moved from one global list to one per gender; renumber on boot so any
// database written before that change comes up consistent.
normalizeRanks();
