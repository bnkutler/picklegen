import { useState } from 'react';
import { api } from '../api.js';

export default function Login({ clubName, onSignedIn }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await api.login(username, password);
      onSignedIn();
    } catch (err) {
      setError(err.message);
      setPassword('');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-wrap">
      <div className="login-card">
        <div className="login-brand">
          <h1>
            picklegen<span className="brand-cursor" aria-hidden="true" />
          </h1>
          {clubName && <p>{clubName}</p>}
        </div>
        <form className="card" onSubmit={submit}>
          {error && <div className="msg msg-error">{error}</div>}
          <div className="field">
            <label htmlFor="username">username</label>
            <input
              id="username"
              type="text"
              value={username}
              autoComplete="username"
              autoCapitalize="none"
              onChange={(e) => setUsername(e.target.value)}
              required
            />
          </div>
          <div className="field">
            <label htmlFor="password">password</label>
            <input
              id="password"
              type="password"
              value={password}
              autoComplete="current-password"
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </div>
          <button className="btn-primary" style={{ width: '100%' }} disabled={busy}>
            {busy ? 'signing in…' : 'sign in'}
          </button>
        </form>
      </div>
    </div>
  );
}
