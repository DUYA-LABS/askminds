import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../api';
import { useApi, timeAgo } from '../hooks';
import { Link, navigate } from '../router';
import { useSession } from '../session';
import { Empty, Notice } from '../components/ui';
import type { Brand, Engine } from '../types';

export function Brands() {
  const { user } = useSession();
  const brands = useApi<{ brands: Brand[] }>('/brands', { pollMs: 15000 });
  const [adding, setAdding] = useState(false);
  const owner = user?.role === 'owner';

  return (
    <div className="page">
      <div className="page-head">
        <h1>Brands</h1>
        {owner && !adding && <button className="primary" onClick={() => setAdding(true)}>Add a brand</button>}
      </div>
      <p className="muted lead">How often AI assistants name each brand when people ask the questions its customers ask.</p>
      {adding && <NewBrand onCancel={() => setAdding(false)} />}
      {brands.error && <Notice kind="error">{brands.error}</Notice>}
      {brands.data && brands.data.brands.length === 0 && !adding && (
        <Empty title="No brands yet">{owner ? 'Add your business (or a client’s), its competitors and the questions its customers ask.' : 'An owner can add the first brand.'}</Empty>
      )}
      <div className="brand-grid">
        {brands.data?.brands.map((b) => {
          const delta = b.visibility != null && b.previousVisibility != null ? Math.round((b.visibility - b.previousVisibility) * 10) / 10 : null;
          return (
            <Link key={b.id} href={`/brands/${b.id}`} className="brand-card">
              <div className="brand-card-head">
                <strong>{b.name}</strong>
                {b.running && <span className="badge badge-running">Running</span>}
              </div>
              <div className="big-number">{b.visibility == null ? '—' : `${b.visibility}%`}</div>
              <div className="muted small">
                {b.visibility == null ? 'Not run yet' : 'of answers name it'}
                {delta !== null && delta !== 0 && <span className={delta > 0 ? 'up' : 'down'}> {delta > 0 ? '▲' : '▼'} {Math.abs(delta)} pts</span>}
              </div>
              <div className="muted small">{b.lastRunAt ? `Last run ${timeAgo(b.lastRunAt)}` : b.market ?? ''}</div>
            </Link>
          );
        })}
      </div>
    </div>
  );
}

function NewBrand({ onCancel }: { onCancel: () => void }) {
  const engines = useApi<{ engines: Engine[] }>('/engines');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      const { id } = await api<{ id: number }>('POST', '/brands', {
        name: f.get('name'),
        website: f.get('website') || null,
        market: f.get('market') || null,
        description: f.get('description') || null,
        aliases: String(f.get('aliases') ?? '').split(',').map((s) => s.trim()).filter(Boolean),
        engines: f.getAll('engines'),
      });
      navigate(`/brands/${id}?tab=setup`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not add the brand');
      setBusy(false);
    }
  };
  return (
    <form className="card stack" onSubmit={submit}>
      <h2>New brand</h2>
      <div className="grid-form">
        <label>Name<input name="name" required minLength={2} placeholder="Kafeero Motors" /></label>
        <label>Website<input name="website" placeholder="kafeero.example" /></label>
        <label>Market or location<input name="market" placeholder="Kampala, Uganda" /></label>
        <label>Other names it goes by<input name="aliases" placeholder="Kafeero, Kafeero Car Hire" /><small className="muted">Separate with commas. At least 3 characters each.</small></label>
      </div>
      <label>What the business does<textarea name="description" rows={2} placeholder="Self-drive and chauffeur car rental with airport pickup" /></label>
      <fieldset className="checks">
        <legend>Ask these AI assistants</legend>
        {engines.data?.engines.length === 0 && <p className="muted small">No assistants are set up yet. Add keys to .env (see Settings).</p>}
        {engines.data?.engines.map((en) => (
          <label key={en.id}><input type="checkbox" name="engines" value={en.id} defaultChecked /> {en.label}</label>
        ))}
      </fieldset>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="row-actions">
        <button className="primary" disabled={busy}>{busy ? 'Adding…' : 'Add brand'}</button>
        <button type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
