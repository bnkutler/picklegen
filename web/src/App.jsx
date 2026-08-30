import { useState, useEffect, useCallback } from 'react';
import { api } from './api.js';
import Login from './pages/Login.jsx';
import Register from './pages/Register.jsx';
import Roster from './pages/Roster.jsx';
import Generate from './pages/Generate.jsx';
import History from './pages/History.jsx';
import Settings from './pages/Settings.jsx';

const TABS = [
  { id: 'generate', label: 'matchups' },
  { id: 'roster', label: 'club rosters' },
  { id: 'history', label: 'history' },
  { id: 'settings', label: 'settings' },
];

// The generator's setup and its results live here rather than inside Generate,
// so switching to a roster, history or settings and back leaves everything --
// including generated matchups -- exactly as it was.
const INITIAL_GENERATOR = {
  rosterId: null,
  courts: 4,
  rankStrength: 'medium',
  presentIds: [],
  presets: [],
  rounds: [{ type: 'gendered', ranked: true }],
  search: '',
  generated: null,
  saved: false,
  // score mode
  scoreMode: false,
  locked: false,
  scores: {},
  ended: false,
};

export default function App() {
  const [authed, setAuthed] = useState(null); // null = still checking
  const [signedOutScreen, setSignedOutScreen] = useState('login');
  const [tab, setTab] = useState('generate');
  const [rosters, setRosters] = useState([]);
  const [members, setMembers] = useState([]);
  const [settings, setSettings] = useState(null);
  const [generator, setGenerator] = useState(INITIAL_GENERATOR);

  useEffect(() => {
    api
      .me()
      .then((r) => {
        setAuthed(r.authenticated);
        // Nothing is known about a club before sign-in, so this only ever
        // arrives for an authed caller.
        if (r.clubName) setSettings((s) => s ?? { clubName: r.clubName, rankStrength: null });
      })
      .catch(() => setAuthed(false));
  }, []);

  useEffect(() => {
    document.title = settings?.clubName ? `picklegen — ${settings.clubName}` : 'picklegen';
  }, [settings?.clubName]);

  // Every roster mutation returns the whole picture, so one setter covers all.
  const applySnapshot = useCallback((snapshot) => {
    setRosters(snapshot.rosters);
    setMembers(snapshot.members);
    return snapshot;
  }, []);

  const refreshRoster = useCallback(
    async () => applySnapshot(await api.getRoster()),
    [applySnapshot],
  );

  useEffect(() => {
    if (!authed) return;
    refreshRoster().catch(() => {});
    api
      .getSettings()
      .then((r) => setSettings(r.settings))
      .catch(() => {});
  }, [authed, refreshRoster]);

  // Default the generator to the first roster once they load, and recover if
  // the roster it was pointed at is deleted.
  useEffect(() => {
    if (rosters.length === 0) return;
    setGenerator((g) =>
      rosters.some((r) => r.id === g.rosterId)
        ? g
        : { ...g, rosterId: rosters[0].id, presentIds: [], presets: [] },
    );
  }, [rosters]);

  // Any 401 from a later call means the cookie expired — bounce to login.
  const handleAuthLoss = useCallback((err) => {
    if (err?.status === 401) setAuthed(false);
  }, []);

  async function logout() {
    await api.logout().catch(() => {});
    setAuthed(false);
    setSignedOutScreen('login');
    setRosters([]);
    setMembers([]);
    // The club name is tenant identity now -- it must not linger on the
    // sign-in screen for whoever sits down next.
    setSettings(null);
    setGenerator(INITIAL_GENERATOR);
  }

  if (authed === null) return <div className="empty">loading…</div>;
  if (!authed) {
    return signedOutScreen === 'register' ? (
      <Register
        onRegistered={() => setAuthed(true)}
        onCancel={() => setSignedOutScreen('login')}
      />
    ) : (
      <Login onSignedIn={() => setAuthed(true)} onRegister={() => setSignedOutScreen('register')} />
    );
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar-inner">
          <div>
            <div className="brand">
              picklegen<span className="brand-cursor" aria-hidden="true" />
            </div>
            {settings?.clubName && <div className="brand-sub">{settings.clubName}</div>}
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
            rosters={rosters}
            members={members}
            settings={settings}
            state={generator}
            setState={setGenerator}
            onAuthLoss={handleAuthLoss}
          />
        </div>
        <div hidden={tab !== 'roster'}>
          <Roster
            rosters={rosters}
            members={members}
            applySnapshot={applySnapshot}
            onAuthLoss={handleAuthLoss}
          />
        </div>
        <div hidden={tab !== 'history'}>
          <History active={tab === 'history'} settings={settings} onAuthLoss={handleAuthLoss} />
        </div>
        <div hidden={tab !== 'settings'}>
          <Settings settings={settings} setSettings={setSettings} onAuthLoss={handleAuthLoss} />
        </div>
      </main>
    </div>
  );
}
