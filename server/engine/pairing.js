// Deterministic pairing engine.
//
// Pure module: no UI, no I/O, no database. Takes a structured round plan plus
// the list of players present and returns the round-by-round matchups.
//
// Design: a single pluggable weighted cost function scores a candidate round,
// and a seeded hill-climb searches for a low-cost assignment. There is no
// separate code path per mode -- "gendered", "mixed", "ranked" and
// repeat-partner avoidance are all cost terms that switch on or off via their
// weights, so several constraints can be active at once without combinatorial
// branching.
//
// Two things are deliberately NOT cost terms, because they are hard rules:
//   * Sit-out fairness. Sit-outs are drawn strictly from the pool of players
//     with the fewest sit-outs so far, so nobody sits a second time until
//     everyone present has sat once. That is an invariant, not a preference.
//   * Locked groups. Those players are frozen into their slots before the
//     search starts, so the search cannot move them at all.
//
// RANK STRENGTH
// -------------
// A ranked round draws its courts from rank groups of `plan.rankGroupSize`
// players. A group size of 4 is the tightest possible: the four best players
// must play each other, then the next four, and so on. A larger group loosens
// that -- with 8, the top eight are free to form either of the two courts
// between them, which is what gives later rounds room to hand people a new
// partner without pulling anyone far out of their rank band.
//
// The rule is expressed as a sliding window rather than fixed blocks: a court
// costs nothing as long as its four players fall inside SOME window of
// `rankGroupSize` consecutive rank positions. With a size of 4 that admits only
// the exact blocks 1-4, 5-8, ...; with 8 it admits anything within eight
// places of everyone else on the court.
//
// Positions are counted within a player's OWN gender list, among the players
// on court this round -- the roster ranks men and women separately, so the
// women's #3 and the men's #3 both sit at position 2 and are treated as
// comparable. That makes one formula serve gendered and mixed rounds alike.
//
// SUBSEQUENT ROUNDS
// -----------------
// Rank groups are recomputed every round from whoever is actually playing that
// round, so sit-outs shift the bands rather than leaving holes in them. Within
// a band the engine avoids handing anyone a partner they have already had, but
// it does NOT avoid rematching opponents: keeping people in their rank band
// matters more than facing a new pair, and refusing rematches is what used to
// drag later rounds away from their bands. Repeat opponents are still counted
// and reported, just not penalised.

import { makeRng, shuffle } from './rng.js';

// Cost weights. Higher = more important. Tuning these changes the engine's
// priorities without touching any of the logic below.
//
// The gaps between them are deliberate: gender composition outranks any
// realistic pile-up of rank-window costs, and one position outside the rank
// window outranks several repeated partnerships. So the tiers hold no matter
// how many smaller problems accumulate.
export const WEIGHTS = {
  gender: 100000, // wrong court composition / wrong team composition
  rankWindow: 1000, // per rank position a court reaches outside its rank group
  repeatPartner: 120, // playing with the same partner again
  teamImbalance: 6, // per rank position of difference between the two teams
};

/** Tightest meaningful rank group: one court's worth of players. */
export const MIN_RANK_GROUP = 4;
/** Used when a plan doesn't say. Two courts' worth -- tight, but not rigid. */
export const DEFAULT_RANK_GROUP = 8;

const TEAM_SPLITS = [
  [[0, 1], [2, 3]],
  [[0, 2], [1, 3]],
  [[0, 3], [1, 2]],
];

const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/**
 * @param {object} args
 * @param {object} args.plan    { courts, rankGroupSize, rounds: [{index, type, ranked}], lockedGroups: [...] }
 * @param {Array}  args.players present players: [{ id, name, gender: 'M'|'F', rank }]
 * @param {number} args.seed
 */
export function generateMatchups({ plan, players, seed = 1 }) {
  const rng = makeRng(seed);
  const groupSize = resolveRankGroup(plan.rankGroupSize);
  // Notes that aren't tied to a round, e.g. "not enough players for a match".
  const notes = [];
  // Round-specific problems, collected as {round, key, message} so identical
  // problems across rounds can be merged into one line at the end.
  const issues = [];

  const roster = players.map((p) => ({
    id: p.id,
    name: p.name,
    gender: p.gender,
    rank: p.rank,
  }));

  const state = {
    partner: new Map(), // pairKey -> times partnered
    opponent: new Map(), // pairKey -> times opposed
    sitOuts: new Map(roster.map((p) => [p.id, 0])),
  };

  // Using fewer courts than are available is normal and not worth reporting --
  // it just means there aren't enough players to fill them.
  const courtCount = Math.min(plan.courts, Math.floor(roster.length / 4));
  if (roster.length < 4) {
    notes.push(
      `only ${roster.length} player${roster.length === 1 ? '' : 's'} present — a doubles match needs 4.`,
    );
  }

  const rounds = [];
  for (const spec of plan.rounds) {
    const round = buildRound({ spec, roster, courtCount, plan, state, rng, issues, groupSize });
    rounds.push(round);
    commitRound(state, round);
  }

  return {
    seed,
    rankGroupSize: groupSize,
    rounds,
    diagnostics: buildDiagnostics(notes, issues, state, roster),
  };
}

/** A rank group is at least one court, and a whole number. */
export function resolveRankGroup(value) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n < MIN_RANK_GROUP) return DEFAULT_RANK_GROUP;
  return n;
}

/**
 * Each player's 0-based standing among the players on court this round,
 * counted within their own gender list. The roster ranks men and women
 * separately, so raw ranks from the two lists aren't comparable -- positions
 * are, which lets one rank-window rule cover gendered and mixed rounds alike.
 */
function rankPositions(playing) {
  const lists = new Map();
  for (const p of playing) {
    if (!lists.has(p.gender)) lists.set(p.gender, []);
    lists.get(p.gender).push(p);
  }
  const positions = new Map();
  for (const list of lists.values()) {
    list.sort((a, b) => a.rank - b.rank);
    list.forEach((p, i) => positions.set(p.id, i));
  }
  return positions;
}

// ---------------------------------------------------------------------------
// One round
// ---------------------------------------------------------------------------

function buildRound({ spec, roster, courtCount, plan, state, rng, issues, groupSize }) {
  if (courtCount === 0) {
    return {
      index: spec.index,
      type: spec.type,
      ranked: spec.ranked,
      courts: [],
      sittingOut: roster.map((p) => p.id),
    };
  }

  const byId = new Map(roster.map((p) => [p.id, p]));
  const locks = resolveLocks({ spec, plan, byId, courtCount, issues });
  const mustPlay = new Set(locks.flatMap((l) => l.playerIds));

  const capacity = courtCount * 4;
  const sitCount = roster.length - capacity;
  const eligibleToSit = roster.filter((p) => !mustPlay.has(p.id));

  if (sitCount > eligibleToSit.length) {
    issues.push({
      round: spec.index,
      key: 'preset-overflow',
      message: 'preset players outnumber the court slots, so some presets were relaxed',
    });
  }

  // Try several fairness-legal sit-out sets and keep whichever produces the
  // cheapest round. This is what lets a gendered round pick sit-outs that leave
  // the remaining players divisible into single-gender courts -- and, in a
  // ranked round, sit-outs that leave the rest sitting in clean rank groups.
  const CANDIDATES = 8;
  let best = null;
  for (let attempt = 0; attempt < CANDIDATES; attempt++) {
    const sitting = pickSitOuts(eligibleToSit, Math.max(0, sitCount), state, rng);
    const sittingIds = new Set(sitting.map((p) => p.id));
    const playing = roster.filter((p) => !sittingIds.has(p.id));
    if (playing.length !== capacity) continue;

    // Rank groups are drawn from this round's players only, so whoever is
    // sitting doesn't leave a gap in the middle of a band.
    const ctx = { positions: rankPositions(playing), groupSize };
    const candidate = assignCourts({ playing, courtCount, spec, state, locks, rng, ctx });
    if (!best || candidate.cost < best.cost) {
      best = { ...candidate, sitting };
    }
    if (best.cost === 0) break;
  }

  if (!best) {
    // Should be unreachable, but never leave the admin with nothing.
    const sitting = eligibleToSit.slice(0, Math.max(0, sitCount));
    const sittingIds = new Set(sitting.map((p) => p.id));
    const playing = roster.filter((p) => !sittingIds.has(p.id));
    const ctx = { positions: rankPositions(playing), groupSize };
    best = { ...assignCourts({ playing, courtCount, spec, state, locks, rng, ctx }), sitting };
  }

  for (const p of best.sitting) {
    state.sitOuts.set(p.id, (state.sitOuts.get(p.id) ?? 0) + 1);
  }

  // A gendered round can't always be satisfied -- 9 women and 7 men across 4
  // courts leaves one court mixed no matter how they're arranged. Record it
  // against this round so identical problems can be merged across rounds.
  if (spec.type === 'gendered') {
    for (const court of best.courts) {
      if (!meetsGenderRule(court, spec)) {
        issues.push({
          round: spec.index,
          key: `gender-court-${court.court}`,
          message: `court ${court.court} couldn't be all one gender — not enough of either gender present`,
        });
      }
    }
  }

  return {
    index: spec.index,
    type: spec.type,
    ranked: spec.ranked,
    courts: best.courts,
    sittingOut: best.sitting.map((p) => p.id),
  };
}

/**
 * Sit-out fairness. Players are bucketed by how many times they have already
 * sat out this session; buckets are consumed in ascending order, each shuffled
 * internally. Because a bucket is fully exhausted before the next one is
 * touched, nobody can sit out twice until everyone present has sat out once.
 */
function pickSitOuts(eligible, count, state, rng) {
  if (count <= 0) return [];
  const tiers = new Map();
  for (const p of eligible) {
    const c = state.sitOuts.get(p.id) ?? 0;
    if (!tiers.has(c)) tiers.set(c, []);
    tiers.get(c).push(p);
  }
  const ordered = [];
  for (const key of [...tiers.keys()].sort((a, b) => a - b)) {
    ordered.push(...shuffle(tiers.get(key), rng));
  }
  return ordered.slice(0, count);
}

// ---------------------------------------------------------------------------
// Locked groups
// ---------------------------------------------------------------------------

function resolveLocks({ spec, plan, byId, courtCount, issues }) {
  const active = (plan.lockedGroups ?? []).filter(
    (g) => Array.isArray(g.rounds) && g.rounds.includes(spec.index),
  );

  const locks = [];
  let courtCursor = 0;
  for (const group of active) {
    const ids = (group.playerIds ?? []).filter((id) => byId.has(id));
    if (ids.length !== (group.playerIds ?? []).length) {
      issues.push({
        round: spec.index,
        key: 'preset-absent',
        message: "a preset included players who aren't checked in — they were left out of it",
      });
    }
    if (ids.length < 2) continue;
    if (ids.length > 4) {
      issues.push({
        round: spec.index,
        key: 'preset-too-big',
        message: 'a preset had more than 4 players — only the first 4 were kept together',
      });
      ids.length = 4;
    }
    if (courtCursor >= courtCount) {
      issues.push({
        round: spec.index,
        key: 'preset-no-court',
        message: 'not enough courts for every preset — one was dropped',
      });
      continue;
    }
    let mode = 'same-court';
    if (group.mode === 'same-team' && ids.length === 2) mode = 'same-team';
    // A fixed match names both sides: playerIds is [teamA, teamA, teamB, teamB]
    // in order, and that order is preserved when the players are placed.
    else if (group.mode === 'fixed-match' && ids.length === 4) mode = 'fixed-match';

    locks.push({ court: courtCursor++, playerIds: ids, mode });
  }
  return locks;
}

// ---------------------------------------------------------------------------
// Court assignment + local search
// ---------------------------------------------------------------------------

function assignCourts({ playing, courtCount, spec, state, locks, rng, ctx }) {
  const total = courtCount * 4;
  const slots = new Array(total).fill(null);
  const frozen = new Array(total).fill(false);
  const byId = new Map(playing.map((p) => [p.id, p]));
  const teamLocks = [];

  // Place locked players first and freeze them so the search can't move them.
  const placed = new Set();
  for (const lock of locks) {
    const base = lock.court * 4;
    lock.playerIds.forEach((id, i) => {
      const player = byId.get(id);
      if (!player || i > 3) return;
      slots[base + i] = player;
      frozen[base + i] = true;
      placed.add(id);
    });
    if (lock.mode === 'same-team') {
      teamLocks.push(new Set(lock.playerIds));
    } else if (lock.mode === 'fixed-match') {
      // Locking both pairs leaves exactly one legal way to split the court --
      // the two sides the admin named -- so no extra machinery is needed.
      teamLocks.push(new Set(lock.playerIds.slice(0, 2)));
      teamLocks.push(new Set(lock.playerIds.slice(2, 4)));
    }
  }

  // Fill the rest. For a ranked round, seed the search in rank order so courts
  // start out already grouped -- a random start leaves the hill-climb stuck in
  // local optima, because swapping any single player between two courts
  // usually makes the grouping worse before it gets better.
  //
  // A gendered round sorts by gender first, so each block of four is one
  // gender and four adjacent ranks at the same time. Anything else interleaves
  // the two lists (women's #1, men's #1, women's #2, ...) so each block of
  // four is two women and two men of comparable standing -- the shape a mixed
  // court wants.
  //
  // The jitter keeps "regenerate" from returning an identical round; anything
  // it breaks, the search below repairs.
  const freePlayers = playing.filter((p) => !placed.has(p.id));
  const posOf = (p) => ctx.positions.get(p.id) ?? 0;
  let free;
  if (spec.ranked) {
    free = freePlayers.slice().sort((a, b) => {
      if (spec.type === 'gendered' && a.gender !== b.gender) return a.gender < b.gender ? -1 : 1;
      const byPosition = posOf(a) - posOf(b);
      if (byPosition !== 0) return byPosition;
      return a.gender < b.gender ? -1 : 1;
    });
    const jitters = Math.max(2, Math.floor(free.length / 3));
    for (let i = 0; i < jitters; i++) {
      const a = Math.floor(rng() * free.length);
      const b = Math.min(free.length - 1, a + 1 + Math.floor(rng() * 3));
      [free[a], free[b]] = [free[b], free[a]];
    }
  } else {
    free = shuffle(freePlayers, rng);
  }
  let cursor = 0;
  for (let i = 0; i < total; i++) {
    if (slots[i] === null) slots[i] = free[cursor++];
  }

  const evaluate = (arr) => totalCost(arr, courtCount, spec, state, teamLocks, ctx);

  let current = slots.slice();
  let currentCost = evaluate(current);
  let best = current.slice();
  let bestCost = currentCost;

  const freeIdx = [];
  for (let i = 0; i < total; i++) if (!frozen[i]) freeIdx.push(i);

  if (freeIdx.length >= 2) {
    const ITERATIONS = 3000;
    for (let i = 0; i < ITERATIONS && bestCost > 0; i++) {
      const a = freeIdx[Math.floor(rng() * freeIdx.length)];
      const b = freeIdx[Math.floor(rng() * freeIdx.length)];
      if (a === b) continue;
      [current[a], current[b]] = [current[b], current[a]];
      const cost = evaluate(current);
      // "<=" lets the search cross plateaus instead of stalling on them.
      if (cost <= currentCost) {
        currentCost = cost;
        if (cost < bestCost) {
          bestCost = cost;
          best = current.slice();
        }
      } else {
        [current[a], current[b]] = [current[b], current[a]];
      }
    }
  }

  const courts = [];
  for (let c = 0; c < courtCount; c++) {
    const four = best.slice(c * 4, c * 4 + 4);
    const split = chooseTeams(four, spec, teamLocks, state, ctx);
    const rankA = split.teamA.reduce((s, p) => s + p.rank, 0) / 2;
    const rankB = split.teamB.reduce((s, p) => s + p.rank, 0) / 2;
    courts.push({
      teamA: split.teamA.map((p) => p.id),
      teamB: split.teamB.map((p) => p.id),
      meta: {
        avgRankA: round1(rankA),
        avgRankB: round1(rankB),
        imbalance: round1(Math.abs(rankA - rankB)),
        composition: describeComposition(four),
        locked: locks.some((l) => l.court === c),
      },
    });
  }

  // Court numbers are only labels, so order them meaningfully: presets first,
  // then courts that satisfy the round's gender rule, and any court that
  // couldn't satisfy it last. Keeping the odd court in a stable position means
  // a recurring problem reads as one note naming several rounds, instead of a
  // different court number each round.
  courts.sort((a, b) => courtOrder(a, spec) - courtOrder(b, spec));
  courts.forEach((court, i) => {
    court.court = i + 1;
  });

  return { courts, cost: bestCost };
}

function courtOrder(court, spec) {
  if (court.meta.locked) return 0;
  return meetsGenderRule(court, spec) ? 1 : 2;
}

function meetsGenderRule(court, spec) {
  if (spec.type !== 'gendered') return true;
  return ['all-men', 'all-women'].includes(court.meta.composition);
}

function totalCost(slots, courtCount, spec, state, teamLocks, ctx) {
  let cost = 0;
  for (let c = 0; c < courtCount; c++) {
    cost += courtCost(slots.slice(c * 4, c * 4 + 4), spec, state, teamLocks, ctx);
  }
  return cost;
}

function courtCost(four, spec, state, teamLocks, ctx) {
  let cost = 0;

  // Court composition. "gendered" means all four players share a gender.
  if (spec.type === 'gendered') {
    const men = four.filter((p) => p.gender === 'M').length;
    cost += Math.min(men, 4 - men) * WEIGHTS.gender;
  }

  // Rank strength. Free as long as the four fit inside some window of
  // `groupSize` consecutive rank positions; charged per position beyond it.
  if (spec.ranked) {
    const positions = four.map((p) => ctx.positions.get(p.id) ?? 0);
    const spread = Math.max(...positions) - Math.min(...positions);
    cost += Math.max(0, spread - (ctx.groupSize - 1)) * WEIGHTS.rankWindow;
  }

  // Everything that depends on *which* two players pair up is decided inside
  // chooseTeams, including repeat costs -- otherwise a court whose four players
  // are fixed (a preset) would pick the same split every round, handing those
  // players the identical partner each time.
  cost += chooseTeams(four, spec, teamLocks, state, ctx).cost;
  return cost;
}

/**
 * Given the four players on a court, choose which two pair up.
 *
 * Only three splits exist, so this enumerates all of them rather than
 * searching. For a ranked round the balanced split (best vs. worst paired
 * against the middle two) wins on rank imbalance, which is how the engine
 * satisfies "similar-rank teammates" and "balanced teams" at the same time:
 * the court is rank-homogeneous, and the split within it is rank-balanced.
 *
 * Repeat-partner cost is scored here too, so that when the same four players
 * share a court across several rounds -- a preset matchup, or a tight rank
 * group -- the partnerships rotate instead of repeating. Facing the same
 * opponents again carries no cost: rematches are the price of keeping people
 * in their rank band, and the band is what the admin asked for.
 */
function chooseTeams(four, spec, teamLocks, state, ctx) {
  let best = null;
  for (const [ia, ib] of TEAM_SPLITS) {
    const teamA = [four[ia[0]], four[ia[1]]];
    const teamB = [four[ib[0]], four[ib[1]]];
    if (breaksTeamLock(teamA, teamB, teamLocks)) continue;

    let cost = 0;
    if (spec.type === 'mixed') {
      // Mixed doubles: each team is one man and one woman.
      cost += teamA[0].gender === teamA[1].gender ? WEIGHTS.gender : 0;
      cost += teamB[0].gender === teamB[1].gender ? WEIGHTS.gender : 0;
    }
    if (spec.ranked) {
      // Compared by rank position, not raw rank, so a mixed team's man and
      // woman are weighed against their own lists rather than each other's.
      const pos = (p) => ctx.positions.get(p.id) ?? 0;
      const diff = Math.abs(pos(teamA[0]) + pos(teamA[1]) - pos(teamB[0]) - pos(teamB[1]));
      cost += diff * WEIGHTS.teamImbalance;
    }

    cost += repeatCost(teamA[0], teamA[1], state.partner, WEIGHTS.repeatPartner);
    cost += repeatCost(teamB[0], teamB[1], state.partner, WEIGHTS.repeatPartner);

    if (!best || cost < best.cost) best = { teamA, teamB, cost };
  }
  // If every split broke a team lock, fall back to the natural order.
  return best ?? { teamA: [four[0], four[1]], teamB: [four[2], four[3]], cost: 0 };
}

function breaksTeamLock(teamA, teamB, teamLocks) {
  if (teamLocks.length === 0) return false;
  for (const lock of teamLocks) {
    const inA = teamA.filter((p) => lock.has(p.id)).length;
    const inB = teamB.filter((p) => lock.has(p.id)).length;
    if (inA > 0 && inB > 0) return true; // locked partners split apart
  }
  return false;
}

function repeatCost(a, b, map, weight) {
  const seen = map.get(pairKey(a.id, b.id)) ?? 0;
  return seen * weight;
}

// ---------------------------------------------------------------------------
// Bookkeeping + reporting
// ---------------------------------------------------------------------------

function commitRound(state, round) {
  for (const court of round.courts) {
    bump(state.partner, court.teamA[0], court.teamA[1]);
    bump(state.partner, court.teamB[0], court.teamB[1]);
    for (const a of court.teamA) {
      for (const b of court.teamB) bump(state.opponent, a, b);
    }
  }
}

function bump(map, a, b) {
  const key = pairKey(a, b);
  map.set(key, (map.get(key) ?? 0) + 1);
}

function describeComposition(four) {
  const men = four.filter((p) => p.gender === 'M').length;
  if (men === 4) return 'all-men';
  if (men === 0) return 'all-women';
  return `${men}M/${4 - men}F`;
}

/**
 * Merge issues that recur across rounds into a single line, so a court that
 * can't be single-gender in rounds 1 and 2 reads as one note naming both
 * rounds rather than the same sentence twice.
 */
function consolidateIssues(issues) {
  const grouped = new Map();
  for (const issue of issues) {
    if (!grouped.has(issue.key)) {
      grouped.set(issue.key, { message: issue.message, rounds: [] });
    }
    const entry = grouped.get(issue.key);
    if (!entry.rounds.includes(issue.round)) entry.rounds.push(issue.round);
  }

  return [...grouped.values()]
    .sort((a, b) => a.rounds[0] - b.rounds[0])
    .map(({ message, rounds }) => `${formatRounds(rounds)} — ${message}`);
}

function formatRounds(rounds) {
  const sorted = [...rounds].sort((a, b) => a - b);
  if (sorted.length === 1) return `round ${sorted[0]}`;
  if (sorted.length === 2) return `rounds ${sorted[0]} and ${sorted[1]}`;
  return `rounds ${sorted.slice(0, -1).join(', ')} and ${sorted[sorted.length - 1]}`;
}

function buildDiagnostics(notes, issues, state, roster) {
  let repeatPartners = 0;
  for (const count of state.partner.values()) if (count > 1) repeatPartners += count - 1;
  let repeatOpponents = 0;
  for (const count of state.opponent.values()) if (count > 1) repeatOpponents += count - 1;

  const sitCounts = [...state.sitOuts.values()];

  return {
    repeatPartners,
    repeatOpponents,
    sitOutSpread:
      sitCounts.length === 0 ? 0 : Math.max(...sitCounts) - Math.min(...sitCounts),
    sitOutCounts: Object.fromEntries(state.sitOuts),
    playerCount: roster.length,
    notes: [...notes, ...consolidateIssues(issues)],
  };
}

const round1 = (n) => Math.round(n * 10) / 10;
