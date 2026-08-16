// Practice standings.
//
// Pure module: given a generated result, the players who were there and the
// scores that got typed in, work out how everyone performed and how that would
// have reordered them FOR THIS PRACTICE ONLY.
//
// Nothing here ever touches the club roster. A player's club rank is carried
// along untouched so the two can sit side by side; the only thing that moves is
// their standing among the people who actually showed up.
//
// Three orderings are offered because clubs disagree about what a night of
// pickleball measures. The choice is a club setting, not a per-session one.

export const RANKING_RULES = {
  winRate: {
    label: 'win rate, then point differential',
    blurb: 'games won as a percentage; margin only settles ties',
  },
  pointDiff: {
    label: 'point differential only',
    blurb: 'total points scored minus points allowed',
  },
  wins: {
    label: 'total wins only',
    blurb: 'games won, ignoring margin',
  },
};

export const DEFAULT_RANKING_RULE = 'winRate';

/** Scores are keyed by round and court, both of which are stable within a result. */
export const scoreKey = (roundIndex, court) => `${roundIndex}-${court}`;

/** A score counts only once both sides hold a real number. */
export function parseScore(entry) {
  if (!entry) return null;
  const a = Number(entry.a);
  const b = Number(entry.b);
  if (entry.a === '' || entry.b === '' || entry.a == null || entry.b == null) return null;
  if (!Number.isFinite(a) || !Number.isFinite(b) || a < 0 || b < 0) return null;
  return { a, b };
}

/** How many courts have a usable score, out of how many were played. */
export function scoreProgress(result, scores = {}) {
  let entered = 0;
  let total = 0;
  for (const round of result.rounds) {
    for (const court of round.courts) {
      total++;
      if (parseScore(scores[scoreKey(round.index, court.court)])) entered++;
    }
  }
  return { entered, total };
}

/**
 * @param {object}   args
 * @param {object}   args.result   engine output
 * @param {Array}    args.players  everyone checked in: [{id, name, gender, rank}]
 * @param {object}   args.scores   { "<round>-<court>": {a, b} }
 * @param {string}   args.rule     key of RANKING_RULES
 * @returns {{F: Array, M: Array}} rows, best first, per gender
 */
export function computeStandings({ result, players, scores = {}, rule = DEFAULT_RANKING_RULE }) {
  const stats = new Map(
    players.map((p) => [
      p.id,
      { games: 0, wins: 0, losses: 0, draws: 0, pointsFor: 0, pointsAgainst: 0 },
    ]),
  );

  for (const round of result.rounds) {
    for (const court of round.courts) {
      const score = parseScore(scores[scoreKey(round.index, court.court)]);
      if (!score) continue;
      const sides = [
        [court.teamA, score.a, score.b],
        [court.teamB, score.b, score.a],
      ];
      for (const [team, mine, theirs] of sides) {
        for (const id of team) {
          const s = stats.get(id);
          if (!s) continue;
          s.games++;
          s.pointsFor += mine;
          s.pointsAgainst += theirs;
          if (mine > theirs) s.wins++;
          else if (mine < theirs) s.losses++;
          else s.draws++;
        }
      }
    }
  }

  const out = {};
  for (const gender of ['F', 'M']) {
    // "Start" rank is standing among those present, not the club rank -- with
    // half the club away, the club's #5 might be the best player in the gym.
    const present = players
      .filter((p) => p.gender === gender)
      .sort((a, b) => a.rank - b.rank);

    const rows = present.map((p, i) => {
      const s = stats.get(p.id);
      const diff = s.pointsFor - s.pointsAgainst;
      return {
        id: p.id,
        name: p.name,
        clubRank: p.rank,
        startRank: i + 1,
        ...s,
        diff,
        winRate: s.games ? (s.wins + s.draws * 0.5) / s.games : 0,
        avgDiff: s.games ? diff / s.games : 0,
      };
    });

    // Only players who got on court can move. Anyone who sat out every round
    // keeps their slot, so a quiet night never costs someone places.
    const movable = rows.filter((r) => r.games > 0);
    const reordered = movable.slice().sort(compareBy(rule));

    const final = rows.slice();
    rows.forEach((row, i) => {
      if (row.games > 0) final[i] = reordered.shift();
    });
    final.forEach((row, i) => {
      row.endRank = i + 1;
      row.delta = row.games > 0 ? row.startRank - row.endRank : null;
    });

    out[gender] = final;
  }
  return out;
}

/** Ordering functions. Every one falls back to the starting rank, so the sort
 *  is total and the result is stable rather than arbitrary on a tie. */
function compareBy(rule) {
  switch (rule) {
    case 'pointDiff':
      return (a, b) => b.diff - a.diff || b.winRate - a.winRate || a.startRank - b.startRank;
    case 'wins':
      return (a, b) => b.wins - a.wins || a.startRank - b.startRank;
    case 'winRate':
    default:
      return (a, b) =>
        b.winRate - a.winRate ||
        b.avgDiff - a.avgDiff ||
        b.pointsFor - a.pointsFor ||
        a.startRank - b.startRank;
  }
}
