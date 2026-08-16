import { describe, it, expect } from 'vitest';
import { computeStandings, scoreProgress, parseScore, scoreKey } from './standings.js';

// Four women ranked 1-4 in the club, all present, on one court.
const women = [
  { id: 'w1', name: 'Ada', gender: 'F', rank: 1 },
  { id: 'w2', name: 'Bea', gender: 'F', rank: 2 },
  { id: 'w3', name: 'Cleo', gender: 'F', rank: 3 },
  { id: 'w4', name: 'Dot', gender: 'F', rank: 4 },
];

const round = (index, teamA, teamB, sittingOut = []) => ({
  index,
  type: 'gendered',
  ranked: true,
  courts: [{ court: 1, teamA, teamB, meta: {} }],
  sittingOut,
});

const rowsById = (list) => Object.fromEntries(list.map((r) => [r.id, r]));

describe('score parsing', () => {
  it('accepts a complete score and rejects an incomplete one', () => {
    expect(parseScore({ a: '11', b: '7' })).toEqual({ a: 11, b: 7 });
    expect(parseScore({ a: 11, b: 0 })).toEqual({ a: 11, b: 0 });
    expect(parseScore({ a: '11', b: '' })).toBeNull();
    expect(parseScore({ a: '', b: '' })).toBeNull();
    expect(parseScore({ a: '11', b: 'x' })).toBeNull();
    expect(parseScore({ a: '-1', b: '5' })).toBeNull();
    expect(parseScore(undefined)).toBeNull();
  });

  it('counts how many courts are scored', () => {
    const result = { rounds: [round(1, ['w1', 'w2'], ['w3', 'w4']), round(2, ['w1', 'w3'], ['w2', 'w4'])] };
    expect(scoreProgress(result, {})).toEqual({ entered: 0, total: 2 });
    expect(scoreProgress(result, { [scoreKey(1, 1)]: { a: '11', b: '5' } })).toEqual({
      entered: 1,
      total: 2,
    });
  });
});

describe('practice standings', () => {
  it('starts everyone at their standing among who showed up, not their club rank', () => {
    // Only the club's #2 and #4 are here, so they are tonight's #1 and #2.
    const present = [women[1], women[3]];
    const result = { rounds: [] };
    const { F } = computeStandings({ result, players: present, scores: {} });
    expect(F.map((r) => [r.name, r.clubRank, r.startRank])).toEqual([
      ['Bea', 2, 1],
      ['Dot', 4, 2],
    ]);
  });

  it('promotes the winner and shows the movement', () => {
    // Ada & Bea lose to Cleo & Dot, twice. Cleo and Dot should climb.
    const result = {
      rounds: [round(1, ['w1', 'w2'], ['w3', 'w4']), round(2, ['w1', 'w2'], ['w3', 'w4'])],
    };
    const scores = {
      [scoreKey(1, 1)]: { a: '5', b: '11' },
      [scoreKey(2, 1)]: { a: '3', b: '11' },
    };
    const { F } = computeStandings({ result, players: women, scores });
    const by = rowsById(F);

    expect(by.w3.endRank).toBeLessThan(by.w1.endRank);
    expect(by.w4.endRank).toBeLessThan(by.w2.endRank);
    // Cleo started 3rd and won everything, so she tops the night.
    expect(by.w3.startRank).toBe(3);
    expect(by.w3.endRank).toBe(1);
    expect(by.w3.delta).toBe(2);
    // Ada started 1st and lost everything.
    expect(by.w1.delta).toBeLessThan(0);
    // Club rank is carried through untouched.
    expect(F.map((r) => r.clubRank).sort()).toEqual([1, 2, 3, 4]);
  });

  it('tallies wins, losses and points from both sides of the net', () => {
    const result = { rounds: [round(1, ['w1', 'w2'], ['w3', 'w4'])] };
    const scores = { [scoreKey(1, 1)]: { a: '11', b: '6' } };
    const by = rowsById(computeStandings({ result, players: women, scores }).F);

    expect(by.w1).toMatchObject({ games: 1, wins: 1, losses: 0, pointsFor: 11, pointsAgainst: 6, diff: 5 });
    expect(by.w3).toMatchObject({ games: 1, wins: 0, losses: 1, pointsFor: 6, pointsAgainst: 11, diff: -5 });
  });

  it('leaves a player who never got on court exactly where they started', () => {
    // Five present, one court: the club's #2 sits out the only round while the
    // other four play. She must neither gain nor lose ground.
    const five = [...women, { id: 'w5', name: 'Eve', gender: 'F', rank: 5 }];
    const result = {
      rounds: [
        {
          index: 1,
          type: 'gendered',
          ranked: true,
          courts: [{ court: 1, teamA: ['w1', 'w3'], teamB: ['w4', 'w5'], meta: {} }],
          sittingOut: ['w2'],
        },
      ],
    };
    const scores = { [scoreKey(1, 1)]: { a: '2', b: '11' } };
    const by = rowsById(computeStandings({ result, players: five, scores }).F);

    expect(by.w2.games).toBe(0);
    expect(by.w2.startRank).toBe(2);
    expect(by.w2.endRank).toBe(2); // held her slot
    expect(by.w2.delta).toBeNull(); // and reports no movement, not zero

    // The players around her still reorder among the remaining slots.
    expect(by.w4.endRank).toBeLessThan(by.w1.endRank);
    expect(new Set(Object.values(by).map((r) => r.endRank)).size).toBe(5);
  });

  it('ignores rounds with no score entered', () => {
    const result = {
      rounds: [round(1, ['w1', 'w2'], ['w3', 'w4']), round(2, ['w1', 'w3'], ['w2', 'w4'])],
    };
    const scores = { [scoreKey(1, 1)]: { a: '11', b: '2' } };
    const by = rowsById(computeStandings({ result, players: women, scores }).F);
    expect(by.w1.games).toBe(1);
  });

  it('never moves anyone when nothing was scored', () => {
    const result = { rounds: [round(1, ['w1', 'w2'], ['w3', 'w4'])] };
    const { F } = computeStandings({ result, players: women, scores: {} });
    for (const row of F) {
      expect(row.endRank).toBe(row.startRank);
      expect(row.delta).toBeNull();
    }
  });

  it('ranks men and women separately', () => {
    const players = [
      ...women.slice(0, 2),
      { id: 'm1', name: 'Ivan', gender: 'M', rank: 1 },
      { id: 'm2', name: 'Jon', gender: 'M', rank: 2 },
    ];
    const result = { rounds: [round(1, ['w1', 'm1'], ['w2', 'm2'])] };
    const scores = { [scoreKey(1, 1)]: { a: '11', b: '4' } };
    const { F, M } = computeStandings({ result, players, scores });
    expect(F.map((r) => r.endRank)).toEqual([1, 2]);
    expect(M.map((r) => r.endRank)).toEqual([1, 2]);
    expect(F.every((r) => r.gender !== 'M')).toBe(true);
  });
});

describe('ranking rules', () => {
  // Ada: 1 win by a huge margin. Bea: 2 wins by a single point each.
  // Win-rate and total-wins favour Bea; point differential favours Ada.
  const players = [
    { id: 'a', name: 'Ada', gender: 'F', rank: 1 },
    { id: 'b', name: 'Bea', gender: 'F', rank: 2 },
    { id: 'x', name: 'Xena', gender: 'F', rank: 3 },
    { id: 'y', name: 'Yara', gender: 'F', rank: 4 },
  ];
  const result = {
    rounds: [
      round(1, ['a', 'x'], ['b', 'y']),
      round(2, ['b', 'x'], ['a', 'y']),
      round(3, ['b', 'y'], ['a', 'x']),
    ],
  };
  const scores = {
    [scoreKey(1, 1)]: { a: '11', b: '0' }, // Ada +11
    [scoreKey(2, 1)]: { a: '11', b: '10' }, // Bea +1
    [scoreKey(3, 1)]: { a: '11', b: '10' }, // Bea +1
  };
  const rankOf = (rule, id) =>
    computeStandings({ result, players, scores, rule }).F.find((r) => r.id === id).endRank;

  it('win rate puts the more consistent winner first', () => {
    expect(rankOf('winRate', 'b')).toBeLessThan(rankOf('winRate', 'a'));
  });

  it('total wins agrees with win rate here', () => {
    expect(rankOf('wins', 'b')).toBeLessThan(rankOf('wins', 'a'));
  });

  it('point differential rewards the blowout instead', () => {
    expect(rankOf('pointDiff', 'a')).toBeLessThan(rankOf('pointDiff', 'b'));
  });

  it('falls back to the default rule when given an unknown one', () => {
    expect(rankOf('nonsense', 'b')).toBe(rankOf('winRate', 'b'));
  });
});
