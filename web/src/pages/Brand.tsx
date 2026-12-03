import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { api, ApiError } from '../api';
import { useApi, shortDate, timeAgo } from '../hooks';
import { Link, navigate, useLocation } from '../router';
import { useSession } from '../session';
import { Bars, Trend } from '../components/charts';
import { Empty, Notice } from '../components/ui';
import type { Brand, Competitor, Engine, OverviewResponse, Question, ResultDetail, ResultRow, RunSummary } from '../types';

type Detail = { brand: Brand; competitors: Competitor[]; questions: Question[] };
const TABS = [
  { key: 'overview', label: 'Overview' },
  { key: 'answers', label: 'Answers' },
  { key: 'setup', label: 'Setup' },
  { key: 'website', label: 'Website check' },
] as const;

export function BrandPage({ id }: { id: number }) {
  const { user } = useSession();
  const { query } = useLocation();
  const tab = TABS.find((t) => t.key === query.get('tab'))?.key ?? 'overview';
  const detail = useApi<Detail>(`/brands/${id}`);
  const [runPoll, setRunPoll] = useState<number | false>(false);
  const ov = useApi<OverviewResponse>(`/brands/${id}/overview`, { pollMs: runPoll });
  const runs = useApi<{ runs: RunSummary[] }>(`/brands/${id}/runs`, { pollMs: runPoll });
  const [error, setError] = useState<string | null>(null);
  const owner = user?.role === 'owner';
  const running = runs.data?.runs.find((r) => r.status === 'running') ?? null;

  useEffect(() => setRunPoll(running ? 4000 : false), [running]);

  if (detail.error && !detail.data) return <div className="page"><Notice kind="error">{detail.error}</Notice><Link href="/">Back to brands</Link></div>;
  if (!detail.data) return <div className="page" aria-busy="true"><p className="muted">Loading…</p></div>;
  const { brand } = detail.data;

  const startRun = async () => {
    setError(null);
    try {
      await api('POST', `/brands/${id}/runs`);
      await Promise.all([runs.reload(), ov.reload()]);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not start the run');
    }
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <Link href="/" className="small">← Brands</Link>
          <h1>{brand.name}</h1>
          <p className="muted small">
            {[brand.market, brand.website && new URL(brand.website).hostname].filter(Boolean).join(' · ')}
            {brand.schedule !== 'off' && brand.next_run_at && ` · next ${brand.schedule} run ${shortDate(brand.next_run_at)}`}
          </p>
        </div>
        {owner && (
          <div className="row-actions">
            {running && <button onClick={() => void api('POST', `/runs/${running.id}/stop`).then(() => Promise.all([runs.reload(), ov.reload()]))}>Stop run</button>}
            <button className="primary" onClick={() => void startRun()} disabled={Boolean(running)}>
              {running ? `Asking… ${running.finished}/${running.total}` : 'Ask the assistants now'}
            </button>
          </div>
        )}
      </div>
      {running && (
        <div className="progress" role="status" aria-label={`Run progress ${running.finished} of ${running.total}`}>
          <span style={{ width: `${(100 * running.finished) / Math.max(1, running.total)}%` }} />
        </div>
      )}
      {error && <Notice kind="error">{error}</Notice>}

      <div className="tabs" role="tablist" aria-label="Brand sections">
        {TABS.map((t) => (
          <Link key={t.key} href={`/brands/${id}?tab=${t.key}`} role="tab" aria-selected={t.key === tab} className={t.key === tab ? 'active' : ''}>
            {t.label}
          </Link>
        ))}
      </div>

      {tab === 'overview' && <OverviewTab data={ov.data} brand={brand} questions={detail.data.questions.filter((q) => q.active).length} />}
      {tab === 'answers' && <AnswersTab detail={detail.data} runs={runs.data?.runs ?? []} labels={ov.data?.engineLabels ?? {}} />}
      {tab === 'setup' && <SetupTab detail={detail.data} owner={owner} reload={() => void detail.reload()} />}
      {tab === 'website' && <WebsiteTab brand={brand} site={ov.data?.site ?? null} owner={owner} reload={() => void ov.reload()} />}
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="stat">
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      {sub && <div className="muted small">{sub}</div>}
    </div>
  );
}

function OverviewTab({ data, brand, questions }: { data: OverviewResponse | null; brand: Brand; questions: number }) {
  if (!data) return <p className="muted">Loading…</p>;
  const { overview: o, recommendations, engineLabels } = data;
  if (!o.run) {
    return (
      <Empty title="No answers yet">
        {questions === 0 ? (
          <>Add the questions your customers ask in <Link href={`/brands/${brand.id}?tab=setup`}>Setup</Link>, then ask the assistants.</>
        ) : (
          <>Press “Ask the assistants now” to see whether they name {brand.name}.</>
        )}
      </Empty>
    );
  }
  const knowledgeOnly = o.byEngine.every((e) => e.kind === 'knowledge');
  return (
    <div className="stack-lg">
      {o.run.status === 'stopped' && <Notice kind="warning">This run stopped early: {o.run.note}</Notice>}
      {knowledgeOnly && (
        <Notice>
          These assistants answered from what they learned in training (no live web search). Add a web-search assistant in .env to see what they find online today.
        </Notice>
      )}
      <div className="stats">
        <Stat label="Visibility" value={o.visibility === null ? '—' : `${o.visibility}%`} sub={`of ${o.answers} answers name ${brand.name}`} />
        <Stat label="Average position" value={o.avgPosition === null ? '—' : `#${o.avgPosition}`} sub="when named" />
        <Stat label="Answers checked" value={o.answers} sub={o.failed ? `${o.failed} could not be checked` : `run ${timeAgo(o.run.started_at)}`} />
        <Stat
          label="AI calls this run"
          value={o.spend.calls}
          sub={o.spend.unknownCostCalls === o.spend.calls ? 'cost not configured' : `≈ $${o.spend.costUsd.toFixed(4)}${o.spend.unknownCostCalls ? ' + unpriced' : ''}`}
        />
      </div>

      <div className="two-col">
        <section className="card">
          <h2>By assistant</h2>
          <Bars rows={o.byEngine.map((e) => ({ label: engineLabels[e.engineId] ?? e.engineId, value: e.visibility, note: e.avgPosition ? `· #${e.avgPosition}` : '' }))} />
        </section>
        <section className="card">
          <h2>Who gets named</h2>
          <Bars rows={o.shareOfVoice.map((s) => ({ label: s.name, value: s.share, highlight: s.type === 'brand' }))} />
        </section>
      </div>

      <section className="card">
        <h2>What to do next</h2>
        {recommendations.length === 0 ? (
          <p className="muted">Nothing urgent. Keep checking regularly.</p>
        ) : (
          <ol className="recs">
            {recommendations.map((r, i) => (
              <li key={i} className={`rec rec-${r.priority}`}>
                <span className={`pill pill-${r.priority}`}>{r.priority}</span>
                <div>
                  <strong>{r.title}</strong>
                  <p className="muted">{r.why}</p>
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>

      <div className="two-col">
        <section className="card">
          <h2>Visibility over time</h2>
          <Trend points={o.trend} />
        </section>
        <section className="card">
          <h2>Sources the assistants cite</h2>
          {o.topDomains.length === 0 ? (
            <p className="muted">{knowledgeOnly ? 'Model-knowledge answers cite no sources.' : 'No sources were cited.'}</p>
          ) : (
            <table className="plain">
              <thead><tr><th scope="col">Site</th><th scope="col" className="num">Citations</th></tr></thead>
              <tbody>
                {o.topDomains.map((d) => (
                  <tr key={d.domain}><td>{d.domain}{d.isBrand && <span className="badge badge-ok"> yours</span>}</td><td className="num">{d.citations}</td></tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>

      {o.gaps.length > 0 && (
        <section className="card">
          <h2>Competitors named, you missing</h2>
          <ul className="gaps">
            {o.gaps.slice(0, 12).map((g, i) => (
              <li key={i}>
                <q>{g.questionText}</q> <span className="muted small">· {engineLabels[g.engineId] ?? g.engineId}</span>
                <div className="small">Named instead: {g.competitors.join(', ')}</div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function AnswersTab({ detail, runs, labels }: { detail: Detail; runs: RunSummary[]; labels: Record<string, string> }) {
  const finished = runs.filter((r) => r.status !== 'running');
  const [runId, setRunId] = useState<number | null>(null);
  const chosen = runId ?? finished[0]?.id ?? null;
  const results = useApi<{ results: ResultRow[] }>(chosen ? `/runs/${chosen}/results` : null);
  const [open, setOpen] = useState<number | null>(null);
  if (!finished.length) return <Empty title="No finished runs yet" />;
  const rows = results.data?.results ?? [];
  const engines = [...new Set(rows.map((r) => r.engine_id))];
  const questions = [...new Set(rows.map((r) => r.question_text))];
  const cell = (q: string, e: string) => rows.find((r) => r.question_text === q && r.engine_id === e);

  return (
    <div className="stack">
      <div className="row-actions">
        <label className="inline">
          Run
          <select value={chosen ?? ''} onChange={(e) => setRunId(Number(e.target.value))}>
            {finished.map((r) => (
              <option key={r.id} value={r.id}>
                {new Date(r.started_at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })} · {r.done} answered{r.failed ? `, ${r.failed} failed` : ''}{r.skipped ? `, ${r.skipped} skipped` : ''}
              </option>
            ))}
          </select>
        </label>
        {chosen && <a className="button" href={`/api/runs/${chosen}/export.csv`} download>Download CSV</a>}
      </div>
      <div className="matrix-wrap">
        <table className="matrix">
          <thead>
            <tr>
              <th scope="col">Question</th>
              {engines.map((e) => <th key={e} scope="col">{labels[e] ?? e}</th>)}
            </tr>
          </thead>
          <tbody>
            {questions.map((q) => (
              <tr key={q}>
                <th scope="row">{q}</th>
                {engines.map((e) => {
                  const r = cell(q, e);
                  if (!r) return <td key={e}>—</td>;
                  const named = r.mentions.find((m) => m.entity_type === 'brand');
                  const comps = r.mentions.filter((m) => m.entity_type === 'competitor').length;
                  return (
                    <td key={e}>
                      <button className={`cell ${r.status !== 'done' ? 'cell-failed' : named ? 'cell-yes' : 'cell-no'}`} onClick={() => setOpen(r.id)}>
                        {r.status !== 'done' ? r.status : named ? (named.position ? `Named #${named.position}` : 'Named') : 'Not named'}
                        {r.status === 'done' && comps > 0 && <span className="small"> · {comps} rival{comps > 1 ? 's' : ''}</span>}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {open && <AnswerViewer id={open} detail={detail} labels={labels} onClose={() => setOpen(null)} />}
    </div>
  );
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Same as the server's normalise(): one output character per input character. */
const normaliseText = (s: string) => [...s].map((ch) => ch.normalize('NFKD').replace(/[\u0300-\u036f]/g, '') || ch).join('').replace(/[\u2018\u2019\u201b]/g, "'").toLowerCase();

function AnswerViewer({ id, detail, labels, onClose }: { id: number; detail: Detail; labels: Record<string, string>; onClose: () => void }) {
  const r = useApi<ResultDetail>(`/results/${id}`);
  // Highlight exactly what was counted for this answer (stored when it was analysed), not today's names.
  const terms = useMemo(
    () =>
      (r.data?.mentions ?? [])
        // Citation-only matches (a cited domain or page) have nothing to mark in the text.
        .filter((m) => normaliseText(r.data?.result.answer ?? '').includes(m.matched))
        .map((m) => ({ term: m.matched, kind: (m.entity_type === 'brand' ? 'brand' : 'comp') as 'brand' | 'comp' }))
        .sort((a, b) => b.term.length - a.term.length),
    [r.data],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // Matching uses the same normalisation as the counting (accents, curly quotes); one character in the
  // normalised text corresponds to one in the original, so the marks land on the original words.
  const highlight = (text: string) => {
    const clean = text.replace(/\*\*(.+?)\*\*/g, '$1').replace(/^#{1,6}\s+/gm, '');
    if (!terms.length) return clean;
    const norm = normaliseText(clean);
    const re = new RegExp(`(?<![\\p{L}\\p{N}])(${terms.map((t) => esc(t.term)).join('|')})(?![\\p{L}\\p{N}])`, 'gu');
    const out: ReactNode[] = [];
    let last = 0;
    for (const m of norm.matchAll(re)) {
      const start = m.index;
      const end = start + m[0].length;
      out.push(clean.slice(last, start));
      const kind = terms.find((t) => t.term === m[0])?.kind ?? 'comp';
      out.push(<mark key={start} className={kind === 'brand' ? 'hl-brand' : 'hl-comp'}>{clean.slice(start, end)}</mark>);
      last = end;
    }
    out.push(clean.slice(last));
    return out;
  };

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <aside className="drawer" role="dialog" aria-modal="true" aria-label="Answer" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-head">
          <div>
            <div className="muted small">{r.data ? labels[r.data.result.engine_id] ?? r.data.result.engine_id : ''}</div>
            <strong>{r.data?.result.question_text}</strong>
          </div>
          <button onClick={onClose} aria-label="Close">Close</button>
        </div>
        {!r.data && <p className="muted">Loading…</p>}
        {r.data && (
          <div className="drawer-body">
            <p className="small">
              <span className={`badge ${r.data.result.engine_kind === 'web' ? 'badge-ok' : ''}`}>{r.data.result.engine_kind === 'web' ? 'Live web search' : 'Model knowledge (no live search)'}</span>{' '}
              {r.data.result.status !== 'done' ? (
                <span className="muted">Not checked: no usable answer</span>
              ) : r.data.mentions.some((m) => m.entity_type === 'brand') ? (
                <mark className="hl-brand">{detail.brand.name} is named</mark>
              ) : (
                <span className="muted">{detail.brand.name} is not named</span>
              )}
            </p>
            {r.data.result.status !== 'done' ? <Notice kind="error">{r.data.result.error}</Notice> : <div className="answer">{highlight(r.data.result.answer ?? '')}</div>}
            {r.data.citations.length > 0 && (
              <>
                <h3>Sources</h3>
                <ul className="sources">
                  {r.data.citations.map((c) => (
                    <li key={c.url}><a href={c.url} target="_blank" rel="noreferrer noopener">{c.title || c.domain}</a> <span className="muted small">{c.domain}</span></li>
                  ))}
                </ul>
              </>
            )}
          </div>
        )}
      </aside>
    </div>
  );
}

function SetupTab({ detail, owner, reload }: { detail: Detail; owner: boolean; reload: () => void }) {
  const { brand, competitors, questions } = detail;
  const engines = useApi<{ engines: Engine[]; helperAi: boolean }>('/engines');
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const [suggestions, setSuggestions] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);

  async function act(fn: () => Promise<unknown>, ok?: string) {
    setMsg(null);
    setBusy(true);
    try {
      await fn();
      if (ok) setMsg({ kind: 'success', text: ok });
      reload();
    } catch (e) {
      setMsg({ kind: 'error', text: e instanceof ApiError ? e.message : 'Something went wrong' });
    } finally {
      setBusy(false);
    }
  }

  const saveDetails = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    void act(
      () =>
        api('PATCH', `/brands/${brand.id}`, {
          name: f.get('name'),
          website: f.get('website') || null,
          market: f.get('market') || null,
          description: f.get('description') || null,
          aliases: String(f.get('aliases') ?? '').split(',').map((s) => s.trim()).filter(Boolean),
          engines: f.getAll('engines'),
          schedule: f.get('schedule'),
        }),
      'Saved',
    );
  };

  return (
    <div className="stack-lg">
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
      {!owner && <Notice>Only owners can change the setup.</Notice>}

      <section className="card">
        <h2>Questions customers ask</h2>
        <p className="muted small">Written the way a customer would type them into ChatGPT, without your brand name.</p>
        <ul className="questions">
          {questions.map((q) => (
            <li key={q.id} className={q.active ? '' : 'inactive'}>
              <span>{q.text}</span>
              {owner && (
                <span className="row-actions">
                  <button className="link small" onClick={() => void act(() => api('PATCH', `/brands/${brand.id}/questions/${q.id}`, { active: !q.active }))}>{q.active ? 'Pause' : 'Resume'}</button>
                  <button className="link small danger" onClick={() => void act(() => api('DELETE', `/brands/${brand.id}/questions/${q.id}`))}>Remove</button>
                </span>
              )}
            </li>
          ))}
          {questions.length === 0 && <li className="muted">No questions yet.</li>}
        </ul>
        {owner && (
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              const form = e.currentTarget;
              const texts = String(new FormData(form).get('texts') ?? '').split('\n').map((s) => s.trim()).filter(Boolean);
              if (texts.length) void act(() => api('POST', `/brands/${brand.id}/questions`, { texts }).then(() => form.reset()));
            }}
          >
            <label>Add questions (one per line)<textarea name="texts" rows={3} placeholder={'best car rental in Kampala\nairport car hire Entebbe with driver'} /></label>
            <div className="row-actions">
              <button disabled={busy}>Add</button>
              {engines.data?.helperAi && (
                <button type="button" disabled={busy} onClick={() => void act(async () => setSuggestions((await api<{ questions: string[] }>('POST', `/brands/${brand.id}/questions/suggest`)).questions))}>
                  Suggest questions with AI
                </button>
              )}
            </div>
          </form>
        )}
        {suggestions && (
          <form
            className="suggestions"
            onSubmit={(e) => {
              e.preventDefault();
              const texts = new FormData(e.currentTarget).getAll('pick').map(String);
              if (texts.length) void act(() => api('POST', `/brands/${brand.id}/questions`, { texts }).then(() => setSuggestions(null)), `Added ${texts.length} question${texts.length > 1 ? 's' : ''}`);
            }}
          >
            <p className="small"><strong>Suggestions</strong> · tick the ones to keep</p>
            {suggestions.map((s) => <label key={s} className="check"><input type="checkbox" name="pick" value={s} defaultChecked /> {s}</label>)}
            <div className="row-actions"><button className="primary">Add ticked</button><button type="button" onClick={() => setSuggestions(null)}>Discard</button></div>
          </form>
        )}
      </section>

      <section className="card">
        <h2>Competitors</h2>
        <ul className="questions">
          {competitors.map((c) => (
            <li key={c.id}>
              <span>{c.name}{c.website && <span className="muted small"> · {new URL(c.website).hostname}</span>}{c.aliases.length > 0 && <span className="muted small"> · also {c.aliases.join(', ')}</span>}</span>
              {owner && <button className="link small danger" onClick={() => void act(() => api('DELETE', `/brands/${brand.id}/competitors/${c.id}`))}>Remove</button>}
            </li>
          ))}
          {competitors.length === 0 && <li className="muted">No competitors yet. Add the businesses you lose customers to.</li>}
        </ul>
        {owner && (
          <form
            className="grid-form"
            onSubmit={(e) => {
              e.preventDefault();
              const form = e.currentTarget;
              const f = new FormData(form);
              void act(() =>
                api('POST', `/brands/${brand.id}/competitors`, {
                  name: f.get('cname'),
                  website: f.get('cwebsite') || null,
                  aliases: String(f.get('caliases') ?? '').split(',').map((s) => s.trim()).filter(Boolean),
                }).then(() => form.reset()),
              );
            }}
          >
            <label>Name<input name="cname" required minLength={2} /></label>
            <label>Website<input name="cwebsite" /></label>
            <label>Other names<input name="caliases" placeholder="comma separated" /></label>
            <button disabled={busy}>Add competitor</button>
          </form>
        )}
      </section>

      <form className="card stack" onSubmit={saveDetails}>
        <h2>Brand details</h2>
        <fieldset disabled={!owner} className="stack">
          <div className="grid-form">
            <label>Name<input name="name" defaultValue={brand.name} required /></label>
            <label>Website<input name="website" defaultValue={brand.website ?? ''} /></label>
            <label>Market or location<input name="market" defaultValue={brand.market ?? ''} /></label>
            <label>Other names<input name="aliases" defaultValue={brand.aliases.join(', ')} /></label>
          </div>
          <label>What the business does<textarea name="description" rows={2} defaultValue={brand.description ?? ''} /></label>
          <fieldset className="checks">
            <legend>Ask these AI assistants</legend>
            {engines.data?.engines.map((en) => (
              <label key={en.id}><input type="checkbox" name="engines" value={en.id} defaultChecked={brand.engines.includes(en.id)} /> {en.label}</label>
            ))}
          </fieldset>
          <label className="inline">
            Ask automatically
            <select name="schedule" defaultValue={brand.schedule}>
              <option value="off">Only when I press the button</option>
              <option value="daily">Every day</option>
              <option value="weekly">Every week</option>
            </select>
          </label>
          <div className="row-actions">
            <button className="primary" disabled={busy || !engines.data}>Save</button>
            <button type="button" className="danger-quiet" disabled={busy} onClick={() => { if (window.confirm(`Delete ${brand.name} and all its results?`)) void act(() => api('DELETE', `/brands/${brand.id}`).then(() => navigate('/'))); }}>Delete brand</button>
          </div>
        </fieldset>
      </form>
    </div>
  );
}

function WebsiteTab({ brand, site, owner, reload }: { brand: Brand; site: OverviewResponse['site']; owner: boolean; reload: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await api('POST', `/brands/${brand.id}/site-check`);
      reload();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'The check failed');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="stack">
      <p className="muted">Checks {brand.website ? new URL(brand.website).hostname : 'the brand website'} for what helps AI assistants find, read and trust it.</p>
      {owner && brand.website && <div><button className="primary" disabled={busy} onClick={() => void run()}>{busy ? 'Checking…' : site ? 'Check again' : 'Check the website'}</button></div>}
      {!brand.website && <Notice>Add the website in Setup first.</Notice>}
      {error && <Notice kind="error">{error}</Notice>}
      {site && (
        <section className="card">
          <h2>{site.passed} of {site.total} checks pass <span className="muted small">· {timeAgo(site.checked_at)}</span></h2>
          <ul className="checklist">
            {site.items.map((i) => (
              <li key={i.id} className={i.passed ? 'pass' : 'fail'}>
                <span className="mark" aria-hidden="true">{i.passed ? '✓' : '✗'}</span>
                <div>
                  <strong>{i.label}</strong> <span className="sr-only">{i.passed ? 'passes' : 'needs work'}</span>
                  <div className="muted small">{i.detail}</div>
                  {!i.passed && i.fix && <div className="small">{i.fix}</div>}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
