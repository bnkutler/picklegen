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

const TYPE_LABEL = { gendered: 'gendered', mixed: 'mixed', any: 'open' };

export default function MatchupView({ result, players }) {
  const nameOf = (id) => players.find((p) => p.id === id)?.name ?? 'unknown';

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
            <table className="matchup-table">
              <thead>
                <tr>
                  <th className="col-court">court</th>
                  <th>team 1</th>
                  <th className="col-vs" />
                  <th>team 2</th>
                </tr>
              </thead>
              <tbody>
                {round.courts.map((court) => (
                  <tr key={court.court}>
                    <td className="col-court">
                      <span className="court-num">{court.court}</span>
                      {court.meta?.locked && <span className="tag preset">preset</span>}
                    </td>
                    <td className="team-cell a">{court.teamA.map(nameOf).join(' & ')}</td>
                    <td className="col-vs">vs</td>
                    <td className="team-cell b">{court.teamB.map(nameOf).join(' & ')}</td>
                  </tr>
                ))}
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
