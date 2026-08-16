// End-of-practice standings.
//
// Two lists side by side per gender: where everyone stood when the night began
// and where the results would have put them. Club rank sits on the left of both
// names, unchanged, as the fixed reference point -- the whole display is about
// the number on the RIGHT of the name moving.
//
// These rankings are for the night only. The club roster is never touched.

import { computeStandings, RANKING_RULES } from '../lib/standings.js';

const GROUPS = [
  { gender: 'F', title: 'women' },
  { gender: 'M', title: 'men' },
];

export default function Standings({ result, players, scores, rule }) {
  const standings = computeStandings({ result, players, scores, rule });
  const anyGames = [...standings.F, ...standings.M].some((r) => r.games > 0);

  return (
    <div className="standings">
      <p className="hint">ranked by {RANKING_RULES[rule]?.label ?? rule}.</p>

      {!anyGames && (
        <div className="msg msg-note">
          no scores were entered, so nobody moved. add scores next to the matchups and hit end
          practice again.
        </div>
      )}

      {GROUPS.map(({ gender, title }) =>
        standings[gender].length === 0 ? null : (
          <section className="standings-group" key={gender}>
            <div className="gender-head">
              <span className="gender-title">{title}</span>
            </div>

            <div className="standings-pair">
              {/* Each column is sorted by the number it displays, so the two
                  read top-to-bottom as 1..N and can be compared at a glance. */}
              <StandingsList
                caption="before"
                rows={[...standings[gender]].sort((a, b) => a.startRank - b.startRank)}
                rankOf={(r) => r.startRank}
              />
              <div className="standings-arrow" aria-hidden="true">
                →
              </div>
              <StandingsList
                caption="after"
                rows={[...standings[gender]].sort((a, b) => a.endRank - b.endRank)}
                rankOf={(r) => r.endRank}
                showDelta
              />
            </div>
          </section>
        ),
      )}
    </div>
  );
}

function StandingsList({ caption, rows, rankOf, showDelta }) {
  return (
    <div className="standings-col">
      <div className="standings-caption">{caption}</div>
      <ul className="standings-list">
        {rows.map((row) => (
          <li className="standings-row" key={row.id}>
            <span className="club-rank" title="club roster rank">
              {row.clubRank}
            </span>
            <span className="standings-name">{row.name}</span>
            {showDelta && <Delta value={row.delta} />}
            <span className="practice-rank">{rankOf(row)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Delta({ value }) {
  // null means the player never got on court, so there is no movement to show
  // rather than a movement of zero.
  if (value === null) return <span className="delta none">—</span>;
  if (value === 0) return <span className="delta flat">±0</span>;
  return (
    <span className={`delta ${value > 0 ? 'up' : 'down'}`}>
      {value > 0 ? `+${value}` : value}
    </span>
  );
}
