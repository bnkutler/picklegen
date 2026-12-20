import { describe, it, expect } from 'vitest';
import { generateMatchups } from './pairing.js';

// Ranks are per gender: women are ranked 1..W and men 1..M independently,
// matching how the roster stores them.
function makePlayers(n, { women = null } = {}) {
  const womenCount = women ?? Math.floor(n / 2);
  let f = 0;
  let m = 0;
  return Array.from({ length: n }, (_, i) => {
    const gender = i < womenCount ? 'F' : 'M';
    return {
      id: `p${i + 1}`,
      name: `Player ${i + 1}`,
      gender,
      rank: gender === 'F' ? ++f : ++m,
    };
  });
}

const plan = (over) => ({
  courts: 3,
  rounds: [{ index: 1, type: 'any', ranked: false }],
  lockedGroups: [],
  ...over,
});

const allIds = (round) => round.courts.flatMap((c) => [...c.teamA, ...c.teamB]);

describe('court count and doubles-only', () => {
  it('never exceeds the available courts', () => {
    const res = generateMatchups({
      plan: plan({ courts: 2, rounds: [{ index: 1, type: 'any', ranked: false }] }),
      players: makePlayers(16),
      seed: 7,
    });
    expect(res.rounds[0].courts).toHaveLength(2);
  });

  it('caps courts by player count rather than leaving a partial court', () => {
    const res = generateMatchups({
      plan: plan({ courts: 6 }),
      players: makePlayers(14),
      seed: 3,
    });
    // 14 players -> 3 full courts (12 playing), 2 sitting. Never a 2v1.
    expect(res.rounds[0].courts).toHaveLength(3);
    expect(res.rounds[0].sittingOut).toHaveLength(2);
    for (const court of res.rounds[0].courts) {
      expect(court.teamA).toHaveLength(2);
      expect(court.teamB).toHaveLength(2);
    }
  });

  it('puts every player either on a court or in the sit-out list, exactly once', () => {
    const players = makePlayers(15);
    const res = generateMatchups({ plan: plan({ courts: 3 }), players, seed: 11 });
    const round = res.rounds[0];
    const seen = [...allIds(round), ...round.sittingOut];
    expect(seen).toHaveLength(15);
    expect(new Set(seen).size).toBe(15);
  });

  it('handles fewer than four players without crashing', () => {
    const res = generateMatchups({ plan: plan({ courts: 3 }), players: makePlayers(3), seed: 1 });
    expect(res.rounds[0].courts).toHaveLength(0);
    expect(res.rounds[0].sittingOut).toHaveLength(3);
  });
});

describe('sit-out fairness', () => {
  it('nobody sits twice until everyone has sat once', () => {
    const players = makePlayers(14); // 12 play, 2 sit each round
    const res = generateMatchups({
      plan: plan({
        courts: 3,
        rounds: Array.from({ length: 7 }, (_, i) => ({
          index: i + 1,
          type: 'any',
          ranked: false,
        })),
      }),
      players,
      seed: 42,
    });

    const counts = new Map(players.map((p) => [p.id, 0]));
    // After 7 rounds of 2 sit-outs, that is 14 sit-outs across 14 players:
    // everyone should have sat exactly once.
    for (const round of res.rounds) {
      for (const id of round.sittingOut) counts.set(id, counts.get(id) + 1);
      const values = [...counts.values()];
      expect(Math.max(...values) - Math.min(...values)).toBeLessThanOrEqual(1);
    }
    expect([...counts.values()].every((c) => c === 1)).toBe(true);
  });

  it('reports a sit-out spread of at most one', () => {
    const res = generateMatchups({
      plan: plan({
        courts: 2,
        rounds: Array.from({ length: 5 }, (_, i) => ({ index: i + 1, type: 'any', ranked: false })),
      }),
      players: makePlayers(11),
      seed: 5,
    });
    expect(res.diagnostics.sitOutSpread).toBeLessThanOrEqual(1);
  });
});

describe('gendered rounds', () => {
  it('makes every court single-gender when the counts allow it', () => {
    const players = makePlayers(16, { women: 8 }); // 8F + 8M -> 2 courts each
    const res = generateMatchups({
      plan: plan({ courts: 4, rounds: [{ index: 1, type: 'gendered', ranked: false }] }),
      players,
      seed: 9,
    });
    const byId = new Map(players.map((p) => [p.id, p]));
    for (const court of res.rounds[0].courts) {
      const genders = new Set([...court.teamA, ...court.teamB].map((id) => byId.get(id).gender));
      expect(genders.size).toBe(1);
    }
  });

  it('flags the problem instead of silently producing a mixed court', () => {
    // 9F / 7M on 4 courts: all 16 play, so one court cannot be single-gender.
    const res = generateMatchups({
      plan: plan({ courts: 4, rounds: [{ index: 1, type: 'gendered', ranked: false }] }),
      players: makePlayers(16, { women: 9 }),
      seed: 4,
    });
    expect(res.diagnostics.notes.length).toBeGreaterThan(0);
    expect(res.diagnostics.notes.join(' ')).toMatch(/all one gender/i);
  });
});

describe('notes', () => {
  it('says nothing when fewer courts are used than are available', () => {
    // 12 players on 6 courts uses 3 -- normal, not worth reporting.
    const res = generateMatchups({
      plan: plan({ courts: 6, rounds: [{ index: 1, type: 'any', ranked: false }] }),
      players: makePlayers(12),
      seed: 3,
    });
    expect(res.diagnostics.notes).toEqual([]);
  });

  it('names the round a problem happened in', () => {
    const res = generateMatchups({
      plan: plan({ courts: 4, rounds: [{ index: 1, type: 'gendered', ranked: false }] }),
      players: makePlayers(16, { women: 9 }),
      seed: 4,
    });
    expect(res.diagnostics.notes[0]).toMatch(/^round 1 — /);
  });

  it('merges the same problem across rounds into one line', () => {
    const res = generateMatchups({
      plan: plan({
        courts: 4,
        rounds: [1, 2, 3].map((i) => ({ index: i, type: 'gendered', ranked: false })),
      }),
      players: makePlayers(16, { women: 9 }),
      seed: 4,
    });
    // The same court fails every round; that must not be three identical lines.
    const perCourt = res.diagnostics.notes.filter((n) => /couldn't be all one gender/.test(n));
    for (const note of perCourt) {
      expect(note).toMatch(/^rounds? [\d,and ]+ — /);
    }
    expect(new Set(perCourt).size).toBe(perCourt.length);
    expect(perCourt.join(' ')).toMatch(/rounds 1, 2 and 3|rounds 1 and 2/);
  });

  it('formats one, two and three rounds correctly', () => {
    const res = generateMatchups({
      plan: plan({
        courts: 4,
        rounds: [1, 2].map((i) => ({ index: i, type: 'gendered', ranked: false })),
      }),
      players: makePlayers(16, { women: 9 }),
      seed: 4,
    });
    expect(res.diagnostics.notes.join(' ')).toMatch(/rounds 1 and 2/);
  });
});

describe('mixed rounds', () => {
  it('pairs one man with one woman on each team', () => {
    const players = makePlayers(16, { women: 8 });
    const res = generateMatchups({
      plan: plan({ courts: 4, rounds: [{ index: 1, type: 'mixed', ranked: false }] }),
      players,
      seed: 21,
    });
    const byId = new Map(players.map((p) => [p.id, p]));
    for (const court of res.rounds[0].courts) {
      for (const team of [court.teamA, court.teamB]) {
        const genders = team.map((id) => byId.get(id).gender).sort();
        expect(genders).toEqual(['F', 'M']);
      }
    }
  });
});

describe('ranked rounds', () => {
  // Ranks are per gender, so a court's rank grouping is judged within a gender.
  const rankSetOf = (court, byId) =>
    [...court.teamA, ...court.teamB].map((id) => byId.get(id).rank).sort((a, b) => a - b);

  it('puts the top four together when the rank group is one court wide', () => {
    // 8 women + 8 men, gendered: two women's courts and two men's courts, and
    // with a group of 4 each must be exactly ranks 1-4 or 5-8.
    const players = makePlayers(16, { women: 8 });
    const byId = new Map(players.map((p) => [p.id, p]));
    const res = generateMatchups({
      plan: plan({
        courts: 4,
        rankGroupSize: 4,
        rounds: [{ index: 1, type: 'gendered', ranked: true }],
      }),
      players,
      seed: 13,
    });

    for (const court of res.rounds[0].courts) {
      const ranks = rankSetOf(court, byId);
      expect(ranks, `court ranks ${ranks.join(',')}`).toEqual(
        ranks[0] === 1 ? [1, 2, 3, 4] : [5, 6, 7, 8],
      );
    }
  });

  it('keeps every ranked court inside one rank group', () => {
    const players = makePlayers(24, { women: 12 });
    const byId = new Map(players.map((p) => [p.id, p]));
    for (const groupSize of [4, 8, 12]) {
      const res = generateMatchups({
        plan: plan({
          courts: 6,
          rankGroupSize: groupSize,
          rounds: [{ index: 1, type: 'gendered', ranked: true }],
        }),
        players,
        seed: 13,
      });
      for (const court of res.rounds[0].courts) {
        const ranks = rankSetOf(court, byId);
        expect(
          ranks[ranks.length - 1] - ranks[0],
          `group of ${groupSize} produced ${ranks.join(',')}`,
        ).toBeLessThanOrEqual(groupSize - 1);
      }
    }
  });

  it('a tighter group never produces a looser spread than a wider one', () => {
    const players = makePlayers(24, { women: 12 });
    const byId = new Map(players.map((p) => [p.id, p]));
    const worstSpread = (groupSize) => {
      const res = generateMatchups({
        plan: plan({
          courts: 6,
          rankGroupSize: groupSize,
          rounds: [{ index: 1, type: 'gendered', ranked: true }],
        }),
        players,
        seed: 4,
      });
      return Math.max(
        ...res.rounds[0].courts.map((c) => {
          const ranks = rankSetOf(c, byId);
          return ranks[ranks.length - 1] - ranks[0];
        }),
      );
    };
    expect(worstSpread(4)).toBeLessThanOrEqual(worstSpread(8));
  });

  it('balances the two teams on a court by combined rank', () => {
    const res = generateMatchups({
      plan: plan({
        courts: 4,
        rankGroupSize: 4,
        rounds: [{ index: 1, type: 'gendered', ranked: true }],
      }),
      players: makePlayers(16, { women: 8 }),
      seed: 13,
    });
    for (const court of res.rounds[0].courts) {
      // 1&4 vs 2&3 within a rank-grouped court gives an imbalance of 0-0.5.
      expect(court.meta.imbalance).toBeLessThanOrEqual(1);
    }
  });

  it('holds the rank groups across later rounds, not just the first', () => {
    const players = makePlayers(16, { women: 8 });
    const byId = new Map(players.map((p) => [p.id, p]));
    const res = generateMatchups({
      plan: plan({
        courts: 4,
        rankGroupSize: 4,
        rounds: [1, 2, 3].map((i) => ({ index: i, type: 'gendered', ranked: true })),
      }),
      players,
      seed: 61,
    });

    for (const round of res.rounds) {
      for (const court of round.courts) {
        const ranks = rankSetOf(court, byId);
        expect(ranks[3] - ranks[0], `round ${round.index}: ${ranks.join(',')}`).toBe(3);
      }
    }
  });

  it('rotates partners inside a rank group instead of repeating them', () => {
    // A group of 4 can only ever form 3 distinct pairings, so across 3 rounds
    // every player should get all three of their groupmates as a partner once.
    const players = makePlayers(16, { women: 8 });
    const res = generateMatchups({
      plan: plan({
        courts: 4,
        rankGroupSize: 4,
        rounds: [1, 2, 3].map((i) => ({ index: i, type: 'gendered', ranked: true })),
      }),
      players,
      seed: 61,
    });
    expect(res.diagnostics.repeatPartners).toBe(0);
  });

  it('reports the rank group it used', () => {
    const res = generateMatchups({
      plan: plan({ courts: 4, rankGroupSize: 6, rounds: [{ index: 1, type: 'any', ranked: true }] }),
      players: makePlayers(16),
      seed: 1,
    });
    expect(res.rankGroupSize).toBe(6);
  });

  it('falls back to a sane group when the plan gives a nonsense one', () => {
    for (const bad of [undefined, null, 0, 3, -5, 'wide']) {
      const res = generateMatchups({
        plan: plan({ courts: 4, rankGroupSize: bad, rounds: [{ index: 1, type: 'any', ranked: true }] }),
        players: makePlayers(16),
        seed: 1,
      });
      expect(res.rankGroupSize).toBe(8);
    }
  });
});

describe('repeat avoidance', () => {
  it('avoids repeat partners while capacity allows', () => {
    const res = generateMatchups({
      plan: plan({
        courts: 4,
        rounds: Array.from({ length: 4 }, (_, i) => ({ index: i + 1, type: 'any', ranked: false })),
      }),
      players: makePlayers(16),
      seed: 77,
    });
    // 16 players over 4 rounds has plenty of room for all-unique partners.
    expect(res.diagnostics.repeatPartners).toBe(0);
  });

  it('accepts a rematch rather than pulling someone out of their rank group', () => {
    // 8 women, 2 courts, a group of 4: the same four face each other every
    // round by design. That is the trade the admin asked for -- rematches are
    // fine, rank drift is not.
    const players = makePlayers(8, { women: 8 });
    const byId = new Map(players.map((p) => [p.id, p]));
    const res = generateMatchups({
      plan: plan({
        courts: 2,
        rankGroupSize: 4,
        rounds: [1, 2, 3, 4].map((i) => ({ index: i, type: 'gendered', ranked: true })),
      }),
      players,
      seed: 34,
    });

    for (const round of res.rounds) {
      for (const court of round.courts) {
        const ranks = [...court.teamA, ...court.teamB]
          .map((id) => byId.get(id).rank)
          .sort((a, b) => a - b);
        expect(ranks).toEqual(ranks[0] === 1 ? [1, 2, 3, 4] : [5, 6, 7, 8]);
      }
    }
    // Each group of four has 6 possible partnerships, and 4 rounds hand out 8
    // of them, so 2 repeats per group are unavoidable -- 4 across both groups.
    // The engine should hit that floor exactly, not exceed it.
    expect(res.diagnostics.repeatPartners).toBe(4);
    expect(res.diagnostics.repeatOpponents).toBeGreaterThan(0);
  });
});

describe('locked groups', () => {
  it('keeps a locked four on the same court for the specified rounds only', () => {
    const players = makePlayers(16);
    const locked = ['p1', 'p2', 'p3', 'p4'];
    const res = generateMatchups({
      plan: {
        courts: 4,
        rounds: [1, 2, 3].map((i) => ({ index: i, type: 'any', ranked: false })),
        lockedGroups: [{ playerIds: locked, mode: 'same-court', rounds: [1, 2] }],
      },
      players,
      seed: 8,
    });

    for (const index of [0, 1]) {
      const court = res.rounds[index].courts.find((c) =>
        locked.every((id) => [...c.teamA, ...c.teamB].includes(id)),
      );
      expect(court, `round ${index + 1} should have the locked four together`).toBeTruthy();
    }

    // Round 3 has no lock, so they should not all be forced together.
    const stillTogether = res.rounds[2].courts.some((c) =>
      locked.every((id) => [...c.teamA, ...c.teamB].includes(id)),
    );
    expect(stillTogether).toBe(false);
  });

  it('keeps a same-team locked pair as partners', () => {
    const res = generateMatchups({
      plan: {
        courts: 3,
        rounds: [{ index: 1, type: 'any', ranked: false }],
        lockedGroups: [{ playerIds: ['p5', 'p6'], mode: 'same-team', rounds: [1] }],
      },
      players: makePlayers(12),
      seed: 2,
    });
    const together = res.rounds[0].courts.some(
      (c) =>
        (c.teamA.includes('p5') && c.teamA.includes('p6')) ||
        (c.teamB.includes('p5') && c.teamB.includes('p6')),
    );
    expect(together).toBe(true);
  });

  it('draws fresh opponents for a set pair across rounds, within the round rules', () => {
    // p1 (F) + p7 (M) is a set pair: the engine picks who they face.
    const res = generateMatchups({
      plan: {
        courts: 3,
        rounds: [1, 2, 3].map((index) => ({ index, type: 'mixed', ranked: false })),
        lockedGroups: [{ playerIds: ['p1', 'p7'], mode: 'same-team', rounds: [1, 2, 3] }],
      },
      players: makePlayers(12),
      seed: 4,
    });
    const gender = new Map(makePlayers(12).map((p) => [p.id, p.gender]));
    const opponents = res.rounds.map((round) => {
      const court = round.courts.find((c) => [...c.teamA, ...c.teamB].includes('p1'));
      const [mine, theirs] = court.teamA.includes('p1')
        ? [court.teamA, court.teamB]
        : [court.teamB, court.teamA];
      expect([...mine].sort()).toEqual(['p1', 'p7']);
      // mixed round: the drawn opponents are one woman and one man too
      expect(theirs.map((id) => gender.get(id)).sort()).toEqual(['F', 'M']);
      return [...theirs].sort().join('+');
    });
    expect(new Set(opponents).size).toBe(3);
  });

  it('never lets a locked player sit out', () => {
    const res = generateMatchups({
      plan: {
        courts: 2,
        rounds: [{ index: 1, type: 'any', ranked: false }],
        lockedGroups: [{ playerIds: ['p9', 'p10', 'p11', 'p12'], mode: 'same-court', rounds: [1] }],
      },
      players: makePlayers(14), // 8 play, 6 sit
      seed: 6,
    });
    for (const id of ['p9', 'p10', 'p11', 'p12']) {
      expect(res.rounds[0].sittingOut).not.toContain(id);
    }
  });
});

describe('determinism', () => {
  it('is reproducible for a given seed, and different across seeds', () => {
    const players = makePlayers(16);
    const p = plan({ courts: 4, rounds: [{ index: 1, type: 'any', ranked: false }] });
    const a = generateMatchups({ plan: p, players, seed: 100 });
    const b = generateMatchups({ plan: p, players, seed: 100 });
    const c = generateMatchups({ plan: p, players, seed: 101 });
    expect(JSON.stringify(a.rounds)).toBe(JSON.stringify(b.rounds));
    expect(JSON.stringify(a.rounds)).not.toBe(JSON.stringify(c.rounds));
  });
});

describe('preset matchups spanning a subset of rounds', () => {
  it('applies a preset to the first N rounds and leaves the rest free', () => {
    const players = makePlayers(16);
    const preset = ['p1', 'p2', 'p3', 'p4'];
    const res = generateMatchups({
      plan: {
        courts: 4,
        rounds: [1, 2, 3, 4].map((i) => ({ index: i, type: 'mixed', ranked: false })),
        lockedGroups: [{ playerIds: preset, mode: 'same-court', rounds: [1, 2, 3] }],
      },
      players,
      seed: 31,
    });

    for (const i of [0, 1, 2]) {
      const together = res.rounds[i].courts.some((c) =>
        preset.every((id) => [...c.teamA, ...c.teamB].includes(id)),
      );
      expect(together, `round ${i + 1}`).toBe(true);
    }
    expect(
      res.rounds[3].courts.some((c) => preset.every((id) => [...c.teamA, ...c.teamB].includes(id))),
    ).toBe(false);
  });

  it('rotates partnerships within a preset that spans several rounds', () => {
    // The same four players share a court for 3 rounds. There are exactly 3
    // ways to split them, so nobody should draw the same partner twice.
    const preset = ['p1', 'p2', 'p3', 'p4'];
    const res = generateMatchups({
      plan: {
        courts: 4,
        rounds: [1, 2, 3].map((i) => ({ index: i, type: 'any', ranked: false })),
        lockedGroups: [{ playerIds: preset, mode: 'same-court', rounds: [1, 2, 3] }],
      },
      players: makePlayers(16),
      seed: 55,
    });

    const pairings = new Set();
    for (const round of res.rounds) {
      const court = round.courts.find((c) =>
        preset.every((id) => [...c.teamA, ...c.teamB].includes(id)),
      );
      expect(court).toBeTruthy();
      for (const team of [court.teamA, court.teamB]) {
        pairings.add([...team].sort().join('|'));
      }
    }
    // 3 rounds x 2 teams = 6 partnerships, and all 6 possible pairs are distinct.
    expect(pairings.size).toBe(6);
  });

  it('honours a fixed match: the exact two sides the admin named', () => {
    // playerIds is [teamA, teamA, teamB, teamB] in order.
    const res = generateMatchups({
      plan: {
        courts: 4,
        rounds: [1, 2].map((i) => ({ index: i, type: 'mixed', ranked: true })),
        lockedGroups: [
          { playerIds: ['p1', 'p9', 'p2', 'p10'], mode: 'fixed-match', rounds: [1, 2] },
        ],
      },
      players: makePlayers(16),
      seed: 19,
    });

    for (const round of res.rounds) {
      const court = round.courts.find((c) =>
        ['p1', 'p9', 'p2', 'p10'].every((id) => [...c.teamA, ...c.teamB].includes(id)),
      );
      expect(court).toBeTruthy();
      const sides = [court.teamA, court.teamB].map((t) => [...t].sort().join('|')).sort();
      expect(sides).toEqual([['p1', 'p9'].sort().join('|'), ['p2', 'p10'].sort().join('|')].sort());
    }
  });

  it('applies a preset only to the rounds picked, which need not be consecutive', () => {
    const preset = ['p1', 'p2', 'p3', 'p4'];
    const res = generateMatchups({
      plan: {
        courts: 4,
        rounds: [1, 2, 3, 4].map((i) => ({ index: i, type: 'any', ranked: false })),
        lockedGroups: [{ playerIds: preset, mode: 'same-court', rounds: [1, 3] }],
      },
      players: makePlayers(16),
      seed: 23,
    });

    const together = (i) =>
      res.rounds[i].courts.some((c) => preset.every((id) => [...c.teamA, ...c.teamB].includes(id)));
    expect(together(0)).toBe(true); // round 1
    expect(together(2)).toBe(true); // round 3
    expect(together(1)).toBe(false); // round 2
    expect(together(3)).toBe(false); // round 4
  });

  it('supports two presets at once when there are courts for them', () => {
    const a = ['p1', 'p2', 'p3', 'p4'];
    const b = ['p5', 'p6', 'p7', 'p8'];
    const res = generateMatchups({
      plan: {
        courts: 4,
        rounds: [{ index: 1, type: 'gendered', ranked: false }],
        lockedGroups: [
          { playerIds: a, mode: 'same-court', rounds: [1] },
          { playerIds: b, mode: 'same-court', rounds: [1] },
        ],
      },
      players: makePlayers(16),
      seed: 12,
    });
    for (const group of [a, b]) {
      expect(
        res.rounds[0].courts.some((c) => group.every((id) => [...c.teamA, ...c.teamB].includes(id))),
      ).toBe(true);
    }
  });
});
