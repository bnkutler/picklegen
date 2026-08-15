import { useState, useMemo, useRef } from 'react';
import { api } from '../api.js';
import MatchupView from '../components/MatchupView.jsx';

let presetCounter = 0;
const newPreset = () => ({
  key: `preset-${++presetCounter}`,
  teamA: [null, null],
  teamB: [null, null],
  rounds: [1],
});

const GROUPS = [
  { gender: 'F', title: 'women' },
  { gender: 'M', title: 'men' },
];

const presetPlayerIds = (p) => [...p.teamA, ...p.teamB].filter(Boolean);
const presetComplete = (p) => presetPlayerIds(p).length === 4;

// State lives in App so it survives switching tabs; this component drives it.
export default function Generate({ roster, state, setState, onAuthLoss }) {
  const { courts, presentIds, presets, rounds, search, generated, saved } = state;
  const set = (patch) => setState((s) => ({ ...s, ...patch }));

  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const resultRef = useRef(null);

  const present = useMemo(
    () => roster.filter((m) => presentIds.includes(m.id)),
    [roster, presentIds],
  );

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    const matches = q ? roster.filter((m) => m.name.toLowerCase().includes(q)) : roster;
    return {
      F: matches.filter((m) => m.gender === 'F'),
      M: matches.filter((m) => m.gender === 'M'),
    };
  }, [roster, search]);

  const problems = useMemo(() => {
    const list = [];
    if (present.length < 4) list.push(`check in at least 4 players (${present.length} so far).`);
    if (rounds.length === 0) list.push('add at least one round.');

    presets.forEach((preset, i) => {
      if (!presetComplete(preset)) list.push(`preset ${i + 1} needs all four players.`);
      if (preset.rounds.length === 0) list.push(`preset ${i + 1} has no rounds selected.`);
      const missing = presetPlayerIds(preset).filter((id) => !presentIds.includes(id));
      if (missing.length > 0) {
        const names = missing.map((id) => roster.find((m) => m.id === id)?.name ?? '?').join(', ');
        list.push(`${names} ${missing.length === 1 ? 'is' : 'are'} in a preset but not checked in.`);
      }
    });

    // Presets are only simultaneous when they share a round.
    for (let r = 1; r <= rounds.length; r++) {
      const inRound = presets.filter((p) => p.rounds.includes(r)).length;
      if (inRound > courts) {
        list.push(`round ${r} has ${inRound} presets but only ${courts} courts.`);
      }
    }
    return list;
  }, [present.length, rounds.length, courts, presets, presentIds, roster]);

  const canSubmit = problems.length === 0;

  function togglePresent(id) {
    set({
      presentIds: presentIds.includes(id)
        ? presentIds.filter((x) => x !== id)
        : [...presentIds, id],
    });
  }

  function updatePreset(index, patch) {
    set({ presets: presets.map((p, j) => (j === index ? { ...p, ...patch } : p)) });
  }

  function buildPlan() {
    return {
      courts,
      rounds: rounds.map((r, i) => ({ index: i + 1, type: r.type, ranked: r.ranked })),
      lockedGroups: presets
        .filter((p) => presetComplete(p) && p.rounds.length > 0)
        .map((p) => ({
          // order matters: [teamA, teamA, teamB, teamB]
          playerIds: [...p.teamA, ...p.teamB],
          mode: 'fixed-match',
          rounds: p.rounds.filter((r) => r <= rounds.length),
        })),
    };
  }

  async function generate() {
    setBusy('generate');
    setError('');
    try {
      const res = await api.generate({ plan: buildPlan(), presentPlayerIds: presentIds });
      set({ generated: res, saved: false });
      requestAnimationFrame(() =>
        resultRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
      );
    } catch (err) {
      onAuthLoss?.(err);
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  async function save() {
    setBusy('save');
    setError('');
    try {
      await api.saveSession({
        label: new Date().toLocaleDateString('en-US', {
          weekday: 'short',
          month: 'short',
          day: 'numeric',
        }),
        instruction: describePlan(courts, rounds, presets),
        plan: buildPlan(),
        players: generated.players,
        result: generated.result,
        seed: generated.seed,
      });
      set({ saved: true });
    } catch (err) {
      onAuthLoss?.(err);
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  return (
    <div className="builder-layout">
      {/* ------------------------- left: the builder ------------------------- */}
      <div className="builder-col">
        {error && <div className="msg msg-error">{error}</div>}

        <section className="card">
          <div className="card-head">
            <h2>courts available</h2>
          </div>
          <div className="stepper">
            <button
              className="btn-secondary"
              onClick={() => set({ courts: Math.max(1, courts - 1) })}
              aria-label="one fewer court"
            >
              −
            </button>
            <span className="stepper-value">{courts}</span>
            <button
              className="btn-secondary"
              onClick={() => set({ courts: Math.min(20, courts + 1) })}
              aria-label="one more court"
            >
              +
            </button>
          </div>
        </section>

        <section className="card">
          <div className="card-head">
            <h2>who's at practice</h2>
            <span className="count-badge">{present.length} checked in</span>
          </div>

          {roster.length === 0 ? (
            <p className="empty">no members yet — add players on the club roster tab first.</p>
          ) : (
            <>
              <div className="btn-row" style={{ marginBottom: 9 }}>
                <button
                  className="btn-secondary btn-sm"
                  onClick={() => set({ presentIds: roster.map((m) => m.id) })}
                >
                  check all
                </button>
                <button className="btn-secondary btn-sm" onClick={() => set({ presentIds: [] })}>
                  clear
                </button>
              </div>

              {roster.length > 10 && (
                <input
                  type="text"
                  value={search}
                  onChange={(e) => set({ search: e.target.value })}
                  placeholder="search players…"
                  style={{ marginBottom: 9 }}
                />
              )}

              <div className="check-list">
                {GROUPS.map(({ gender, title }) =>
                  visible[gender].length === 0 ? null : (
                    <div key={gender}>
                      <div className="check-sub">
                        {title} · {visible[gender].filter((m) => presentIds.includes(m.id)).length}/
                        {visible[gender].length}
                      </div>
                      {visible[gender].map((member) => {
                        const checked = presentIds.includes(member.id);
                        return (
                          <label
                            key={member.id}
                            className={`check-row ${checked ? 'checked' : ''}`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => togglePresent(member.id)}
                            />
                            <span className="check-name">{member.name}</span>
                          </label>
                        );
                      })}
                    </div>
                  ),
                )}
              </div>
              {visible.F.length === 0 && visible.M.length === 0 && (
                <p className="empty">no players match “{search}”.</p>
              )}
            </>
          )}
        </section>

        <section className="card">
          <div className="card-head">
            <h2>preset matchups</h2>
            <button
              className="btn-secondary btn-sm"
              onClick={() => set({ presets: [...presets, newPreset()] })}
              disabled={present.length < 4}
            >
              + add preset
            </button>
          </div>
          <p className="hint">
            optional. set an exact match — who partners whom and who they play — and pick the rounds
            it runs. everyone else gets matched around them.
          </p>

          {presets.length === 0 ? (
            <p className="empty" style={{ padding: '12px 0' }}>
              no presets — every court will be generated.
            </p>
          ) : (
            presets.map((preset, i) => (
              <PresetCard
                key={preset.key}
                index={i}
                preset={preset}
                present={present}
                roundCount={rounds.length}
                onChange={(patch) => updatePreset(i, patch)}
                onRemove={() => set({ presets: presets.filter((_, j) => j !== i) })}
              />
            ))
          )}
        </section>

        <section className="card">
          <div className="card-head">
            <h2>rounds</h2>
            <button
              className="btn-secondary btn-sm"
              onClick={() =>
                set({
                  rounds: [
                    ...rounds,
                    { ...(rounds[rounds.length - 1] ?? { type: 'gendered', ranked: true }) },
                  ],
                })
              }
            >
              + add round
            </button>
          </div>

          {rounds.length === 0 ? (
            <p className="empty" style={{ padding: '12px 0' }}>
              add a round to get started.
            </p>
          ) : (
            rounds.map((round, i) => (
              <div className="round-editor" key={i}>
                <div className="round-editor-head">
                  <span>round {i + 1}</span>
                  <button
                    className="btn-ghost btn-sm"
                    onClick={() =>
                      set({
                        rounds: rounds.filter((_, j) => j !== i),
                        // keep preset round choices valid as rounds disappear
                        presets: presets.map((p) => ({
                          ...p,
                          rounds: p.rounds
                            .filter((r) => r !== i + 1)
                            .map((r) => (r > i + 1 ? r - 1 : r)),
                        })),
                      })
                    }
                    aria-label={`remove round ${i + 1}`}
                  >
                    remove
                  </button>
                </div>
                <Segmented
                  value={round.type}
                  options={[
                    { value: 'gendered', label: 'gendered' },
                    { value: 'mixed', label: 'mixed' },
                  ]}
                  onChange={(type) =>
                    set({ rounds: rounds.map((r, j) => (j === i ? { ...r, type } : r)) })
                  }
                />
                <Segmented
                  value={round.ranked ? 'ranked' : 'unranked'}
                  options={[
                    { value: 'ranked', label: 'ranked' },
                    { value: 'unranked', label: 'unranked' },
                  ]}
                  onChange={(v) =>
                    set({
                      rounds: rounds.map((r, j) =>
                        j === i ? { ...r, ranked: v === 'ranked' } : r,
                      ),
                    })
                  }
                />
              </div>
            ))
          )}
        </section>

        <div className="submit-bar">
          {problems.length > 0 && (
            <div className="msg msg-note">
              <ul>
                {problems.map((p, i) => (
                  <li key={i}>{p}</li>
                ))}
              </ul>
            </div>
          )}
          <button
            className="btn-primary btn-lg"
            onClick={generate}
            disabled={!canSubmit || busy === 'generate'}
          >
            {busy === 'generate' ? 'generating…' : 'generate matchups'}
          </button>
        </div>
      </div>

      {/* ------------------------- right: the results ------------------------- */}
      <div className="results-col" ref={resultRef}>
        <section className="card results-card">
          <div className="card-head">
            <h2>matchups</h2>
            {generated && (
              <span className="count-badge">
                {generated.result.rounds.length} rounds · {generated.players.length} players
              </span>
            )}
          </div>

          {!generated ? (
            <p className="empty">set up the left side, then hit generate matchups.</p>
          ) : (
            <>
              <div className="btn-row" style={{ marginBottom: 12 }}>
                <button className="btn-secondary" onClick={generate} disabled={busy === 'generate'}>
                  {busy === 'generate' ? 'reshuffling…' : '↻ regenerate'}
                </button>
                <button className="btn-primary" onClick={save} disabled={busy === 'save' || saved}>
                  {saved ? '✓ saved to history' : busy === 'save' ? 'saving…' : 'save these matchups'}
                </button>
                <button className="btn-secondary" onClick={() => window.print()}>
                  print
                </button>
              </div>

              {generated.result.diagnostics.notes.length > 0 && (
                <div className="msg msg-note">
                  <div className="msg-title">notes</div>
                  <ul>
                    {generated.result.diagnostics.notes.map((note, i) => (
                      <li key={i}>{note}</li>
                    ))}
                  </ul>
                </div>
              )}

              <MatchupView result={generated.result} players={generated.players} />

              <p className="hint" style={{ marginTop: 4 }}>
                {generated.result.diagnostics.repeatPartners === 0
                  ? 'no repeated partners across the session.'
                  : `${generated.result.diagnostics.repeatPartners} repeated partnership(s) — unavoidable with this many rounds.`}
              </p>
            </>
          )}
        </section>
      </div>
    </div>
  );
}

/* ------------------------------ sub-components ------------------------------ */

function PresetCard({ index, preset, present, roundCount, onChange, onRemove }) {
  const used = presetPlayerIds(preset);

  const setSlot = (side, slot, id) =>
    onChange({ [side]: preset[side].map((v, i) => (i === slot ? id : v)) });

  const toggleRound = (n) =>
    onChange({
      rounds: preset.rounds.includes(n)
        ? preset.rounds.filter((r) => r !== n)
        : [...preset.rounds, n].sort((a, b) => a - b),
    });

  return (
    <div className="preset-card">
      <div className="round-editor-head">
        <span>preset {index + 1}</span>
        <button className="btn-ghost btn-sm" onClick={onRemove}>
          remove
        </button>
      </div>

      <div className="side">
        <PlayerSlot
          id={preset.teamA[0]}
          present={present}
          used={used}
          onPick={(id) => setSlot('teamA', 0, id)}
        />
        <span className="side-amp">&amp;</span>
        <PlayerSlot
          id={preset.teamA[1]}
          present={present}
          used={used}
          onPick={(id) => setSlot('teamA', 1, id)}
        />
      </div>

      <div className="vs-rule">vs</div>

      <div className="side">
        <PlayerSlot
          id={preset.teamB[0]}
          present={present}
          used={used}
          onPick={(id) => setSlot('teamB', 0, id)}
        />
        <span className="side-amp">&amp;</span>
        <PlayerSlot
          id={preset.teamB[1]}
          present={present}
          used={used}
          onPick={(id) => setSlot('teamB', 1, id)}
        />
      </div>

      <label style={{ marginTop: 9, marginBottom: 0 }}>rounds they play this match</label>
      <div className="round-picker">
        {Array.from({ length: Math.max(1, roundCount) }, (_, i) => i + 1).map((n) => (
          <button
            key={n}
            className={`round-toggle ${preset.rounds.includes(n) ? 'on' : ''}`}
            aria-pressed={preset.rounds.includes(n)}
            onClick={() => toggleRound(n)}
          >
            {n}
          </button>
        ))}
      </div>
    </div>
  );
}

/** One blank in a preset: a chosen player, or a typeahead to pick one. */
function PlayerSlot({ id, present, used, onPick }) {
  const [query, setQuery] = useState('');
  const player = present.find((p) => p.id === id);

  const suggestions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return present
      .filter((p) => !used.includes(p.id) && p.name.toLowerCase().includes(q))
      .slice(0, 6);
  }, [query, present, used]);

  if (player) {
    return (
      <div className="slot">
        <div className="slot-filled">
          <span className="slot-name">{player.name}</span>
          <button
            className="chip-x"
            onClick={() => onPick(null)}
            aria-label={`remove ${player.name}`}
          >
            ×
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="slot">
      <input
        type="text"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="name…"
        aria-label="pick a player"
        onKeyDown={(e) => {
          if (e.key === 'Enter' && suggestions[0]) {
            e.preventDefault();
            onPick(suggestions[0].id);
            setQuery('');
          }
        }}
      />
      {suggestions.length > 0 && (
        <ul className="suggestions">
          {suggestions.map((p) => (
            <li key={p.id}>
              <button
                onClick={() => {
                  onPick(p.id);
                  setQuery('');
                }}
              >
                {p.name}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Segmented({ value, options, onChange }) {
  return (
    <div className="segmented" role="group">
      {options.map((opt) => (
        <button
          key={opt.value}
          className={value === opt.value ? 'active' : ''}
          aria-pressed={value === opt.value}
          onClick={() => onChange(opt.value)}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

/** Human-readable summary stored alongside a saved session. */
function describePlan(courts, rounds, presets) {
  const parts = [`${courts} court${courts === 1 ? '' : 's'}`];
  const grouped = [];
  for (const round of rounds) {
    const label = `${round.type} ${round.ranked ? 'ranked' : 'unranked'}`;
    const last = grouped[grouped.length - 1];
    if (last && last.label === label) last.count++;
    else grouped.push({ label, count: 1 });
  }
  parts.push(grouped.map((g) => `${g.count} ${g.label}`).join(', then '));
  if (presets.length > 0) {
    parts.push(`${presets.length} preset${presets.length === 1 ? '' : 's'}`);
  }
  return parts.join(' · ');
}
