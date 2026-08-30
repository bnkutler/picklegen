import { useState } from 'react';
import { api } from '../api.js';

/**
 * Club sign-up. Gated by one shared invite code that the person running the
 * deployment hands out; a successful registration signs this browser in.
 */
export default function Register({ onRegistered, onCancel }) {
  const [form, setForm] = useState({
    clubName: '',
    inviteCode: '',
    contactEmail: '',
    username: '',
    password: '',
  });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));

  async function submit(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await api.register({
        ...form,
        username: form.username.trim().toLowerCase(),
      });
      onRegistered();
    } catch (err) {
      setError(err.message);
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
          <p>register a club</p>
        </div>
        <form className="card" onSubmit={submit}>
          {error && <div className="msg msg-error">{error}</div>}

          <div className="field">
            <label htmlFor="reg-club">club name</label>
            <input id="reg-club" type="text" value={form.clubName} maxLength={60} onChange={set('clubName')} required />
          </div>

          <div className="field">
            <label htmlFor="reg-invite">invite code</label>
            <input id="reg-invite" type="text" value={form.inviteCode} autoCapitalize="none" onChange={set('inviteCode')} required />
            <p className="hint" style={{ margin: '4px 0 0' }}>
              from whoever runs this picklegen.
            </p>
          </div>

          <div className="field">
            <label htmlFor="reg-email">contact email</label>
            <input id="reg-email" type="email" value={form.contactEmail} autoComplete="email" onChange={set('contactEmail')} required />
            <p className="hint" style={{ margin: '4px 0 0' }}>
              nothing is ever emailed to you. it is how you can be identified if your club is
              locked out.
            </p>
          </div>

          <div className="field">
            <label htmlFor="reg-user">username</label>
            <input
              id="reg-user"
              type="text"
              value={form.username}
              autoComplete="username"
              autoCapitalize="none"
              onChange={set('username')}
              required
            />
            <p className="hint" style={{ margin: '4px 0 0' }}>
              shared by everyone who runs your club's matchups, and unique across every club here —
              so you may need a second choice.
            </p>
          </div>

          <div className="field">
            <label htmlFor="reg-pass">password</label>
            <input
              id="reg-pass"
              type="password"
              value={form.password}
              autoComplete="new-password"
              minLength={8}
              onChange={set('password')}
              required
            />
            <p className="hint" style={{ margin: '4px 0 0' }}>
              at least 8 characters. everyone in your club shares it.
            </p>
          </div>

          <button className="btn-primary" style={{ width: '100%' }} disabled={busy}>
            {busy ? 'registering…' : 'register club'}
          </button>
          <p className="hint" style={{ margin: '12px 0 0', textAlign: 'center' }}>
            already have a login?{' '}
            <button type="button" className="link-btn" onClick={onCancel}>
              sign in
            </button>
          </p>
        </form>
      </div>
    </div>
  );
}
