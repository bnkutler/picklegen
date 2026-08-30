import { useState, useEffect } from 'react';
import { api } from '../api.js';
import ConfirmButton from '../components/ConfirmButton.jsx';
import MatchupView from '../components/MatchupView.jsx';
import Standings from '../components/Standings.jsx';
import { DEFAULT_RANKING_RULE } from '../lib/standings.js';

export default function History({ active, settings, onAuthLoss }) {
  const [tab, setTab] = useState('matchups');
  const [sessions, setSessions] = useState([]);
  const [open, setOpen] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // This tab stays mounted while hidden, so refetch each time it's opened --
  // otherwise a session saved on the matchups tab wouldn't show up here.
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    api
      .listSessions()
      .then((r) => {
        if (!cancelled) setSessions(r.sessions);
      })
      .catch((err) => {
        if (cancelled) return;
        onAuthLoss?.(err);
        setError(err.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [active, onAuthLoss]);

  async function view(id) {
    setError('');
    try {
      const { session } = await api.getSession(id);
      setOpen(session);
      setTab('matchups');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      onAuthLoss?.(err);
      setError(err.message);
    }
  }

  async function remove(session) {
    setError('');
    try {
      await api.deleteSession(session.id);
      setSessions((list) => list.filter((s) => s.id !== session.id));
      if (open?.id === session.id) setOpen(null);
    } catch (err) {
      onAuthLoss?.(err);
      setError(err.message);
    }
  }

  if (open) {
    return (
      <>
        <div className="card">
          <div className="card-head">
            <h1>{open.label}</h1>
            <button className="btn-secondary btn-sm" onClick={() => setOpen(null)}>
              ← all sessions
            </button>
          </div>
          {open.instruction && <p className="hint">“{open.instruction}”</p>}
          <p className="hint" style={{ margin: 0 }}>
            {open.players.length} players · {open.result.rounds.length} rounds ·{' '}
            {new Date(open.createdAt).toLocaleString()}
          </p>
        </div>
        <div className="card">
          {/* Standings only exist for a night somebody actually scored. */}
          {open.scores && (
            <div className="segmented" style={{ marginBottom: 12 }}>
              {[
                { value: 'matchups', label: 'matchups & scores' },
                { value: 'standings', label: 'standings' },
              ].map((opt) => (
                <button
                  key={opt.value}
                  className={tab === opt.value ? 'active' : ''}
                  aria-pressed={tab === opt.value}
                  onClick={() => setTab(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}

          {open.scores && tab === 'standings' ? (
            <Standings
              result={open.result}
              players={open.players}
              scores={open.scores}
              rule={settings?.scoreRanking ?? DEFAULT_RANKING_RULE}
            />
          ) : (
            <MatchupView
              result={open.result}
              players={open.players}
              scores={open.scores ?? undefined}
            />
          )}
        </div>
      </>
    );
  }

  return (
    <div className="card">
      <div className="card-head">
        <h1>past sessions</h1>
      </div>
      {error && <div className="msg msg-error">{error}</div>}
      {loading ? (
        <p className="empty">loading…</p>
      ) : sessions.length === 0 ? (
        <p className="empty">
          nothing saved yet. generate matchups and hit “save these matchups” to keep them here.
        </p>
      ) : (
        sessions.map((session) => (
          <div key={session.id} style={{ display: 'flex', gap: 8, alignItems: 'stretch' }}>
            <button className="history-item" onClick={() => view(session.id)}>
              <span className="history-meta">
                <span className="history-label">
                  {session.label}
                  {session.scored && <span className="tag preset">scored</span>}
                </span>
                <span className="history-sub">
                  {session.instruction || new Date(session.createdAt).toLocaleString()}
                </span>
              </span>
              <span aria-hidden="true">›</span>
            </button>
            <ConfirmButton
              className="btn-danger btn-sm"
              style={{ marginBottom: 8 }}
              question={`delete ${session.label}?`}
              onConfirm={() => remove(session)}
              aria-label={`delete ${session.label}`}
            >
              ✕
            </ConfirmButton>
          </div>
        ))
      )}
    </div>
  );
}
