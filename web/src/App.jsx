import { useState, useEffect, useCallback } from 'react';
import { api } from './api.js';
import Login from './pages/Login.jsx';
import Roster from './pages/Roster.jsx';
import Generate from './pages/Generate.jsx';
import History from './pages/History.jsx';

const TABS = [
  { id: 'generate', label: 'matchups' },
  { id: 'roster', label: 'club roster' },
  { id: 'history', label: 'history' },
];

// The generator's setup and its results live here rather than inside Generate,
// so switching to the roster or history and back leaves everything -- including
// generated matchups -- exactly as it was.
const INITIAL_GENERATOR = {
  courts: 4,
  presentIds: [],
  presets: [],
  rounds: [{ type: 'gendered', ranked: true }],
  search: '',
  generated: null,
  saved: false,
};

export default function App() {
  const [authed, setAuthed] = useState(null); // null = still checking
  const [tab, setTab] = useState('generate');
  const [roster, setRoster] = useState([]);
  const [generator, setGenerator] = useState(INITIAL_GENERATOR);

  useEffect(() => {
    api
      .me()
      .then((r) => setAuthed(r.authenticated))
      .catch(() => setAuthed(false));
  }, []);

  const refreshRoster = useCallback(async () => {
    const { members } = await api.getRoster();
    setRoster(members);
    return members;
  }, []);

  useEffect(() => {
    if (authed) refreshRoster().catch(() => {});
  }, [authed, refreshRoster]);

  // Any 401 from a later call means the cookie expired — bounce to login.
  const handleAuthLoss = useCallback((err) => {
    if (err?.status === 401) setAuthed(false);
  }, []);

  async function logout() {
    await api.logout().catch(() => {});
    setAuthed(false);
    setRoster([]);
    setGenerator(INITIAL_GENERATOR);
  }

  if (authed === null) return <div className="empty">loading…</div>;
  if (!authed) return <Login onSignedIn={() => setAuthed(true)} />;

  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar-inner">
          <div>
            <div className="brand">
              picklegen<span className="brand-cursor" aria-hidden="true" />
            </div>
            <div className="brand-sub">wisconsin pickleball club</div>
          </div>
          <button className="tab" onClick={logout}>
            sign out
          </button>
        </div>
        <nav className="tabs" role="tablist">
          {TABS.map((t) => (
            <button
              key={t.id}
              role="tab"
              className="tab"
              aria-selected={tab === t.id}
              onClick={() => setTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </nav>
      </header>

      {/* Every tab stays mounted and is hidden rather than unmounted, so work in
          progress (and scroll position) survives moving between them. */}
      <main>
        <div hidden={tab !== 'generate'}>
          <Generate
            roster={roster}
            state={generator}
            setState={setGenerator}
            onAuthLoss={handleAuthLoss}
          />
        </div>
        <div hidden={tab !== 'roster'}>
          <Roster roster={roster} setRoster={setRoster} onAuthLoss={handleAuthLoss} />
        </div>
        <div hidden={tab !== 'history'}>
          <History active={tab === 'history'} onAuthLoss={handleAuthLoss} />
        </div>
      </main>
    </div>
  );
}
