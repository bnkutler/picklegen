// Round-by-round matchup table. Used for a freshly generated set and for a
// saved session pulled out of history, so it takes a plain players list rather
// than reading the live roster -- a player who later leaves the club still
// renders correctly in an old session.
//
// Renders as a table on wide screens; CSS restructures each row into a stacked
// card on phones, which is how it gets read courtside.
//
// Whether a round was ranked is a setup detail, not something anyone needs
// while reading the court assignments, so it isn't shown here. Neither are
// average ranks. Problems are reported once, consolidated, above the rounds.
//
// Scores are optional. Pass `scores` alone to show them read-only (history, or
// after practice has ended); add `onScore` to make them editable.

import { scoreKey, parseScore } from '../lib/standings.js';

const TYPE_LABEL = { gendered: 'gendered', mixed: 'mixed', any: 'open' };

export default function MatchupView({ result, players, scores, onScore }) {
  const nameOf = (id) => players.find((p) => p.id === id)?.name ?? 'unknown';
  const scoring = !!scores;

  return (
    <div>
      {result.rounds.map((round) => (
        <section className="round-block" key={round.index}>
          <div className="round-head">
            <span className="round-title">round {round.index}</span>
            <span className="tag">{TYPE_LABEL[round.type] ?? round.type}</span>
          </div>

          {round.courts.length === 0 ? (
            <p className="empty">no matches this round.</p>
          ) : (
            <table className={`matchup-table${scoring ? ' scoring' : ''}`}>
              <thead>
                <tr>
                  <th className="col-court">court</th>
                  <th>team 1</th>
                  {scoring && <th className="col-score">score</th>}
                  <th className="col-vs" />
                  {scoring && <th className="col-score">score</th>}
                  <th>team 2</th>
                </tr>
              </thead>
              <tbody>
                {round.courts.map((court) => {
                  const key = scoreKey(round.index, court.court);
                  const entry = scores?.[key] ?? { a: '', b: '' };
                  const done = !!parseScore(entry);
                  const winner = done && Number(entry.a) !== Number(entry.b)
                    ? Number(entry.a) > Number(entry.b) ? 'a' : 'b'
                    : null;

                  return (
                    <tr key={court.court} className={done ? 'scored' : ''}>
                      <td className="col-court">
                        <span className="court-num">{court.court}</span>
                        {court.meta?.locked && <span className="tag preset">preset</span>}
                      </td>
                      <td className={`team-cell a${winner === 'a' ? ' won' : ''}`}>
                        {court.teamA.map(nameOf).join(' & ')}
                      </td>
                      {scoring && (
                        <td className="col-score sa">
                          <ScoreCell
                            value={entry.a}
                            editable={!!onScore}
                            label={`team 1 score, court ${court.court} round ${round.index}`}
                            onChange={(v) => onScore(key, { ...entry, a: v })}
                          />
                        </td>
                      )}
                      <td className="col-vs">vs</td>
                      {scoring && (
                        <td className="col-score sb">
                          <ScoreCell
                            value={entry.b}
                            editable={!!onScore}
                            label={`team 2 score, court ${court.court} round ${round.index}`}
                            onChange={(v) => onScore(key, { ...entry, b: v })}
                          />
                        </td>
                      )}
                      <td className={`team-cell b${winner === 'b' ? ' won' : ''}`}>
                        {court.teamB.map(nameOf).join(' & ')}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}

          {round.sittingOut.length > 0 && (
            <div className="sitting">
              sitting out: <b>{round.sittingOut.map(nameOf).join(', ')}</b>
            </div>
          )}
        </section>
      ))}
    </div>
  );
}

function ScoreCell({ value, editable, label, onChange }) {
  if (!editable) return <span className="score-static">{value === '' ? '—' : value}</span>;
  return (
    <input
      className="score-input"
      type="number"
      inputMode="numeric"
      min="0"
      max="99"
      value={value ?? ''}
      aria-label={label}
      placeholder="–"
      onChange={(e) => onChange(e.target.value)}
    />
  );
}
