import { useState, useEffect } from 'react';
import { api } from '../api.js';
import { RANKING_RULES, DEFAULT_RANKING_RULE } from '../lib/standings.js';
import InfoTip from '../components/InfoTip.jsx';

const LEVELS = [
  { key: 'high', label: 'high', blurb: 'tightest — you play people right around your rank' },
  { key: 'medium', label: 'medium', blurb: 'a middle band' },
  { key: 'low', label: 'low', blurb: 'loosest — still ranked, but a wider net' },
];

export default function Settings({ settings, setSettings, onAuthLoss }) {
  const [clubName, setClubName] = useState('');
  const [mode, setMode] = useState('auto');
  const [groups, setGroups] = useState({ high: '4', medium: '8', low: '12' });
  const [scoreRanking, setScoreRanking] = useState(DEFAULT_RANKING_RULE);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  // Load the saved values in, and reload them whenever a save comes back.
  useEffect(() => {
    if (!settings?.rankStrength) return;
    setClubName(settings.clubName);
    setScoreRanking(settings.scoreRanking ?? DEFAULT_RANKING_RULE);
    setMode(settings.rankStrength.mode);
    setGroups({
      high: String(settings.rankStrength.groups.high),
      medium: String(settings.rankStrength.groups.medium),
      low: String(settings.rankStrength.groups.low),
    });
  }, [settings]);

  const auto = settings?.rankStrength?.autoGroups ?? { high: 4, medium: 8, low: 12 };
  const numbers = {
    high: Number(groups.high),
    medium: Number(groups.medium),
    low: Number(groups.low),
  };

  const problems = [];
  if (!clubName.trim()) problems.push('the club name cannot be empty.');
  if (mode === 'custom') {
    for (const { key, label } of LEVELS) {
      if (!Number.isInteger(numbers[key]) || numbers[key] < 4) {
        problems.push(`${label} must be a whole number of 4 or more.`);
      }
    }
    if (problems.length === 0) {
      if (numbers.high >= numbers.medium) problems.push('high must be smaller than medium.');
      if (numbers.medium >= numbers.low) problems.push('medium must be smaller than low.');
    }
  }

  async function save(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    setSaved(false);
    try {
      const { settings: next } = await api.saveSettings({
        clubName: clubName.trim(),
        scoreRanking,
        rankStrength: mode === 'custom' ? { mode, groups: numbers } : { mode: 'auto' },
      });
      setSettings(next);
      setSaved(true);
    } catch (err) {
      onAuthLoss?.(err);
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (!settings?.rankStrength) return <p className="empty">loading settings…</p>;

  return (
    <div style={{ maxWidth: 620 }}>
      <form onSubmit={save}>
      <div className="card">
        <div className="card-head">
          <h1>settings</h1>
        </div>

        {error && <div className="msg msg-error">{error}</div>}

        <div className="field">
          <label htmlFor="club-name">club name</label>
          <input
            id="club-name"
            type="text"
            value={clubName}
            maxLength={60}
            onChange={(e) => {
              setClubName(e.target.value);
              setSaved(false);
            }}
          />
          <p className="hint" style={{ margin: '4px 0 0' }}>
            shown under picklegen at the top of every page.
          </p>
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <h2>
            rank strength
            <InfoTip label="rank strength">
              a ranked round draws each court from a group of players standing near each other in
              the rankings. these numbers say how big that group is — the smaller the number, the
              tighter the match. set high to 4 and the top four players must play each other.
            </InfoTip>
          </h2>
        </div>

        <div className="segmented" style={{ marginBottom: 12 }}>
          {[
            { value: 'auto', label: 'auto' },
            { value: 'custom', label: 'custom' },
          ].map((opt) => (
            <button
              key={opt.value}
              type="button"
              className={mode === opt.value ? 'active' : ''}
              aria-pressed={mode === opt.value}
              onClick={() => {
                setMode(opt.value);
                setSaved(false);
              }}
            >
              {opt.label}
            </button>
          ))}
        </div>

        {LEVELS.map(({ key, label, blurb }) => (
          <div className="strength-row" key={key}>
            <div className="strength-meta">
              <span className="strength-name">{label}</span>
              <span className="strength-blurb">{blurb}</span>
            </div>
            {mode === 'auto' ? (
              <span className="strength-auto">{auto[key]} players</span>
            ) : (
              <input
                type="number"
                min="4"
                step="1"
                value={groups[key]}
                aria-label={`${label} group size`}
                onChange={(e) => {
                  setGroups((g) => ({ ...g, [key]: e.target.value }));
                  setSaved(false);
                }}
              />
            )}
          </div>
        ))}

        <p className="hint" style={{ margin: '10px 0 0' }}>
          {mode === 'auto'
            ? `auto uses ${auto.high} / ${auto.medium} / ${auto.low} — one court, two courts, three courts' worth of players.`
            : 'high has to be smaller than medium, and medium smaller than low.'}
        </p>
      </div>

      <div className="card">
        <div className="card-head">
          <h2>
            score mode ranking
            <InfoTip label="score mode ranking">
              how score mode turns a night of results into a practice ranking. this never changes
              the club roster — it only decides the order of the after list.
            </InfoTip>
          </h2>
        </div>

        {Object.entries(RANKING_RULES).map(([key, { label, blurb }]) => (
          <label className={`radio-row ${scoreRanking === key ? 'on' : ''}`} key={key}>
            <input
              type="radio"
              name="score-ranking"
              value={key}
              checked={scoreRanking === key}
              onChange={() => {
                setScoreRanking(key);
                setSaved(false);
              }}
            />
            <span className="radio-meta">
              <span className="radio-name">{label}</span>
              <span className="radio-blurb">{blurb}</span>
            </span>
          </label>
        ))}
      </div>

      <div className="card">
        {problems.length > 0 && (
          <div className="msg msg-note">
            <ul>
              {problems.map((p, i) => (
                <li key={i}>{p}</li>
              ))}
            </ul>
          </div>
        )}
        <button className="btn-primary" disabled={busy || problems.length > 0}>
          {saved ? '✓ saved' : busy ? 'saving…' : 'save settings'}
        </button>
        </div>
      </form>

      <PasswordCard onAuthLoss={onAuthLoss} />
    </div>
  );
}

/**
 * Change the club's shared password.
 *
 * With one password shared by every admin, this is also how a club evicts
 * someone who has left: changing it signs every other device out. Nothing is
 * emailed by this app, so there is no self-serve reset -- a club that loses
 * this password has to be let back in from the command line.
 */
function PasswordCard({ onAuthLoss }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  const problem =
    next.length > 0 && next.length < 8
      ? 'use a password of at least 8 characters.'
      : confirm.length > 0 && next !== confirm
        ? 'the two new passwords do not match.'
        : '';

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    setDone(false);
    try {
      await api.changePassword(current, next);
      setCurrent('');
      setNext('');
      setConfirm('');
      setDone(true);
    } catch (err) {
      onAuthLoss?.(err);
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const ready = current && next.length >= 8 && next === confirm;

  return (
    <form className="card" onSubmit={submit}>
      <div className="card-head">
        <h2>club password</h2>
      </div>

      {error && <div className="msg msg-error">{error}</div>}
      {done && (
        <div className="msg msg-note">
          password changed. everyone else signed in to this club has been signed out.
        </div>
      )}

      <p className="hint">
        everyone who runs your club's matchups shares this password. changing it signs every
        other device out — which is how you remove someone who has left.
      </p>

      <div className="field">
        <label htmlFor="pw-current">current password</label>
        <input
          id="pw-current"
          type="password"
          value={current}
          autoComplete="current-password"
          onChange={(e) => {
            setCurrent(e.target.value);
            setDone(false);
          }}
        />
      </div>
      <div className="field">
        <label htmlFor="pw-new">new password</label>
        <input
          id="pw-new"
          type="password"
          value={next}
          autoComplete="new-password"
          onChange={(e) => {
            setNext(e.target.value);
            setDone(false);
          }}
        />
      </div>
      <div className="field">
        <label htmlFor="pw-confirm">new password again</label>
        <input
          id="pw-confirm"
          type="password"
          value={confirm}
          autoComplete="new-password"
          onChange={(e) => {
            setConfirm(e.target.value);
            setDone(false);
          }}
        />
      </div>

      {problem && <div className="msg msg-note">{problem}</div>}

      <button className="btn-primary" disabled={busy || !ready}>
        {busy ? 'changing…' : 'change password'}
      </button>
    </form>
  );
}
