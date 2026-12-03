import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../api';
import { useApi } from '../hooks';
import { useSession } from '../session';
import { Notice } from '../components/ui';
import type { Status, User } from '../types';

export function Settings() {
  const { user } = useSession();
  const status = useApi<Status>('/status');
  const s = status.data;
  const owner = user?.role === 'owner';
  return (
    <div className="page narrow">
      <h1>Settings</h1>
      <section className="card">
        <h2>AI assistants</h2>
        {s && s.engines.length === 0 && <Notice kind="warning">No AI assistants are set up. Add keys to .env (see .env.example and docs/assistants.md), then restart.</Notice>}
        <ul className="people">
          {s?.engines.map((e) => (
            <li key={e.id}><strong>{e.label}</strong> <span className="muted">{e.kind === 'web' ? 'live web search' : 'model knowledge (no live search)'}</span></li>
          ))}
        </ul>
        <p className="muted small">Assistants are set in .env so keys never pass through this page.</p>
      </section>
      <section className="card">
        <h2>Helper AI and limits</h2>
        <dl className="kv">
          <dt>Helper AI</dt><dd>{s?.helperAi.configured ? s.helperAi.model : 'Not set up (question ideas and answer ordering are off)'}</dd>
          <dt>Calls per run</dt><dd>up to {s?.limits.maxCallsPerRun}</dd>
          <dt>Cost per run</dt><dd>{s?.limits.maxCostPerRunUsd ? `up to $${s.limits.maxCostPerRunUsd}` : 'no cost limit set'}</dd>
          <dt>Last 30 days</dt><dd>{s?.last30Days.calls ?? 0} AI calls{s && s.pricedModels.length ? `, about $${s.last30Days.estimatedCostUsd.toFixed(4)}` : ' (prices not configured)'}</dd>
        </dl>
      </section>
      {owner && <Users />}
      <ChangePassword />
    </div>
  );
}

function Users() {
  const users = useApi<User[]>('/users');
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const add = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    setMsg(null);
    try {
      await api('POST', '/users', { name: f.get('name'), email: f.get('email'), password: f.get('password'), role: f.get('role') });
      setMsg({ kind: 'success', text: 'User added. Give them their password in person or by phone.' });
      form.reset();
      void users.reload();
    } catch (err) {
      setMsg({ kind: 'error', text: err instanceof ApiError ? err.message : 'Could not add the user' });
    }
  };
  return (
    <section className="card">
      <h2>People</h2>
      <ul className="people">
        {users.data?.map((u) => (
          <Person key={u.id} person={u} onChange={(text, kind) => { setMsg({ kind, text }); void users.reload(); }} />
        ))}
      </ul>
      <h3>Add a person</h3>
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
      <form className="grid-form" onSubmit={add}>
        <label>Name<input name="name" required /></label>
        <label>Email<input name="email" type="email" required /></label>
        <label>Temporary password<input name="password" type="password" minLength={10} required autoComplete="new-password" /></label>
        <label>Role
          <select name="role" defaultValue="reviewer">
            <option value="reviewer">Viewer (sees results, cannot run or change)</option>
            <option value="owner">Owner (also changes settings)</option>
          </select>
        </label>
        <button className="primary">Add person</button>
      </form>
    </section>
  );
}

function Person({ person, onChange }: { person: User; onChange: (text: string, kind: 'success' | 'error') => void }) {
  const { user } = useSession();
  const [resetting, setResetting] = useState(false);
  const self = user?.id === person.id;
  const change = async (body: Record<string, unknown>, done: string) => {
    try {
      await api('PATCH', `/users/${person.id}`, body);
      onChange(done, 'success');
    } catch (e) {
      onChange(e instanceof ApiError ? e.message : 'Could not change this person', 'error');
    }
  };
  return (
    <li className="person">
      <div>
        <strong>{person.name}</strong> <span className="muted">{person.email} · {person.role}{person.disabled_at ? ' · access off' : ''}{self ? ' · you' : ''}</span>
      </div>
      {!self && (
        <div className="row-actions">
          <button className="link small" onClick={() => void change({ role: person.role === 'owner' ? 'reviewer' : 'owner' }, 'Role changed')}>
            Make {person.role === 'owner' ? 'viewer' : 'owner'}
          </button>
          <button className="link small" onClick={() => void change({ disabled: !person.disabled_at }, person.disabled_at ? 'Access turned back on' : 'Access turned off and signed out')}>
            {person.disabled_at ? 'Turn access on' : 'Turn access off'}
          </button>
          {!resetting && <button className="link small" onClick={() => setResetting(true)}>Set new password</button>}
        </div>
      )}
      {resetting && (
        <form
          className="row-actions"
          onSubmit={(e) => {
            e.preventDefault();
            const pw = String(new FormData(e.currentTarget).get('pw') ?? '');
            void change({ password: pw }, 'Password set. Give it to them in person or by phone.').then(() => setResetting(false));
          }}
        >
          <input name="pw" type="password" minLength={10} required placeholder="New password (10+ characters)" autoComplete="new-password" aria-label={`New password for ${person.name}`} />
          <button className="primary">Save</button>
          <button type="button" onClick={() => setResetting(false)}>Cancel</button>
        </form>
      )}
    </li>
  );
}

function ChangePassword() {
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    setMsg(null);
    try {
      await api('POST', '/me/password', { current: f.get('current'), next: f.get('next') });
      setMsg({ kind: 'success', text: 'Password changed. Other devices were signed out.' });
      form.reset();
    } catch (err) {
      setMsg({ kind: 'error', text: err instanceof ApiError ? err.message : 'Could not change the password' });
    }
  };
  return (
    <section className="card">
      <h2>Your password</h2>
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
      <form className="grid-form" onSubmit={submit}>
        <label>Current password<input name="current" type="password" required autoComplete="current-password" /></label>
        <label>New password<input name="next" type="password" required minLength={10} autoComplete="new-password" /></label>
        <button>Change password</button>
      </form>
    </section>
  );
}
