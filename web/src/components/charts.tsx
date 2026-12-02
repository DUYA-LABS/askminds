/** Horizontal bars with the value written beside each, so the numbers are readable without the bars. */
export function Bars({ rows, unit = '%', max = 100 }: { rows: { label: string; value: number | null; highlight?: boolean; note?: string }[]; unit?: string; max?: number }) {
  return (
    <ul className="bars">
      {rows.map((r) => (
        <li key={r.label} className={r.highlight ? 'bar-row highlight' : 'bar-row'}>
          <span className="bar-label" title={r.label}>{r.label}</span>
          <span className="bar-track" aria-hidden="true">
            <span className="bar-fill" style={{ width: `${Math.max(0, Math.min(100, ((r.value ?? 0) / max) * 100))}%` }} />
          </span>
          <span className="bar-value">{r.value === null ? '—' : `${r.value}${unit}`}{r.note ? <span className="muted small"> {r.note}</span> : null}</span>
        </li>
      ))}
    </ul>
  );
}

/** Visibility across runs. Points are labelled with their value; a single run shows as one point. */
export function Trend({ points }: { points: { date: string; visibility: number | null }[] }) {
  const w = 560;
  const h = 160;
  const pad = { l: 36, r: 16, t: 14, b: 26 };
  const usable = points.filter((p) => p.visibility !== null) as { date: string; visibility: number }[];
  if (!usable.length) return <p className="muted">No finished runs yet.</p>;
  const x = (i: number) => (usable.length === 1 ? pad.l + (w - pad.l - pad.r) / 2 : pad.l + (i * (w - pad.l - pad.r)) / (usable.length - 1));
  const y = (v: number) => pad.t + (1 - v / 100) * (h - pad.t - pad.b);
  const path = usable.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.visibility).toFixed(1)}`).join(' ');
  const label = `Visibility over ${usable.length} run${usable.length > 1 ? 's' : ''}: ${usable.map((p) => `${p.visibility}%`).join(', ')}`;
  return (
    <svg className="trend" viewBox={`0 0 ${w} ${h}`} role="img" aria-label={label}>
      {[0, 50, 100].map((v) => (
        <g key={v}>
          <line x1={pad.l} x2={w - pad.r} y1={y(v)} y2={y(v)} className="grid" />
          <text x={pad.l - 8} y={y(v) + 4} textAnchor="end" className="axis">{v}%</text>
        </g>
      ))}
      <path d={path} className="line" />
      {usable.map((p, i) => (
        <g key={p.date}>
          <circle cx={x(i)} cy={y(p.visibility)} r={4} className="dot" />
          <text x={x(i)} y={y(p.visibility) - 9} textAnchor="middle" className="point-label">{p.visibility}%</text>
          {(i === 0 || i === usable.length - 1) && (
            <text x={x(i)} y={h - 6} textAnchor="middle" className="axis">{new Date(p.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</text>
          )}
        </g>
      ))}
    </svg>
  );
}
