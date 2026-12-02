import { useEffect, useState } from 'react';
import { getSlo, getScoreboard, getPostmortems, getPostmortem } from '../lib/api';

/** Poll `fn` every `ms`; returns {data, error}. */
function usePoll(fn, ms) {
  const [state, setState] = useState({ data: null, error: null });
  useEffect(() => {
    let alive = true;
    const run = () => fn().then((data) => alive && setState({ data, error: null }), (e) => alive && setState((s) => ({ ...s, error: e.message })));
    run();
    const t = setInterval(run, ms);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [fn, ms]);
  return state;
}

const pct = (x, d = 1) => (x === null || x === undefined ? '—' : `${(x * 100).toFixed(d)}%`);
const dur = (s) => {
  if (s === null || s === undefined || !Number.isFinite(s)) return '—';
  const v = Math.round(s);
  return v >= 60 ? `${Math.floor(v / 60)}m ${String(v % 60).padStart(2, '0')}s` : `${v}s`;
};
const budgetColor = (r) => (r === null || r === undefined ? 'var(--text-dim)' : r < 0.25 ? 'var(--signal-crit)' : r < 0.75 ? 'var(--signal-warn)' : 'var(--signal-ok)');
const burnColor = (b) => (b === null || b === undefined ? 'var(--text-dim)' : b >= 14.4 ? 'var(--signal-crit)' : b >= 6 ? 'var(--signal-warn)' : b > 1 ? 'var(--signal-warn)' : 'var(--text)');

/** Error budget remaining + burn rate per customer-facing service. */
export function ErrorBudgets() {
  const { data, error } = usePoll(getSlo, 15000);
  if (error && !data) return <p className="mono" role="alert" style={{ color: 'var(--signal-crit)', fontSize: 12 }}>Error budgets unavailable: {error}</p>;
  if (!data) return <p className="mono" style={{ fontSize: 12, color: 'var(--text-dim)' }}>Loading error budgets…</p>;
  return (
    <div>
      <p className="mono" style={{ fontSize: 11.5, color: 'var(--text-dim)', margin: '0 0 8px' }}>
        SLO {pct(data.objective)} non-5xx at the gateway over {data.window_days} days · burn rate 1 = exactly on budget, ≥14.4 pages
        {data.services.some((s) => s.projected) ? ` · window volume projected from ${Math.max(...data.services.map((s) => s.observed_hours))} h of samples` : ''}
      </p>
      <table className="mono" style={{ width: '100%', fontSize: 12, borderCollapse: 'collapse' }}>
        <caption className="sr-only">Error budget per service</caption>
        <thead>
          <tr style={{ color: 'var(--text-dim)', textAlign: 'left' }}>
            <th style={{ padding: '4px 6px' }}>Service</th>
            <th style={{ padding: '4px 6px', width: '40%' }}>Budget left</th>
            <th style={{ padding: '4px 6px' }}>SLI</th>
            <th style={{ padding: '4px 6px' }}>5xx / req</th>
            <th style={{ padding: '4px 6px' }}>Burn 5m · 1h</th>
          </tr>
        </thead>
        <tbody>
          {data.services.map((s) => {
            const left = s.remaining;
            const w = left === null ? 0 : Math.max(0, Math.min(1, left)) * 100;
            return (
              <tr key={s.service} style={{ borderTop: '1px solid var(--border)' }}>
                <td style={{ padding: '6px' }}><b>{s.service}</b> <span style={{ color: 'var(--text-dim)' }}>{s.label}</span></td>
                <td style={{ padding: '6px' }}>
                  <div role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(w)} aria-label={`${s.service} error budget left`}
                    style={{ height: 8, background: 'var(--bg-panel-raised)', borderRadius: 4, overflow: 'hidden' }}>
                    <div style={{ width: `${w}%`, height: '100%', background: budgetColor(left), transition: 'width .4s' }} />
                  </div>
                  <span style={{ color: budgetColor(left) }}>{left !== null && left < 0 ? `exhausted (${pct(left)})` : pct(left)}</span>
                </td>
                <td style={{ padding: '6px' }}>{pct(s.sli, 2)}</td>
                <td style={{ padding: '6px' }}>{s.errors} / {s.requests}</td>
                <td style={{ padding: '6px' }}>
                  <span style={{ color: burnColor(s.burn_rate?.['5m']) }}>{s.burn_rate?.['5m'] ?? '—'}</span>{' · '}
                  <span style={{ color: burnColor(s.burn_rate?.['1h']) }}>{s.burn_rate?.['1h'] ?? '—'}</span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {data.last_error && <p className="mono" style={{ fontSize: 11, color: 'var(--signal-warn)' }}>sampler: {data.last_error}</p>}
    </div>
  );
}

/** Postmortems written automatically when incidents resolve; view + export. */
export function Postmortems() {
  const { data, error } = usePoll(getPostmortems, 20000);
  const [open, setOpen] = useState(null);
  const [text, setText] = useState('');
  const view = async (file) => {
    if (open === file) return setOpen(null);
    setOpen(file);
    setText('Loading…');
    try {
      setText(await getPostmortem(file));
    } catch (e) {
      setText(`Could not load: ${e.message}`);
    }
  };
  const exportMd = () => {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: open });
    a.click();
    URL.revokeObjectURL(url);
  };
  if (error && !data) return <p className="mono" role="alert" style={{ color: 'var(--signal-crit)', fontSize: 12 }}>Postmortems unavailable: {error}</p>;
  const list = data?.postmortems ?? [];
  if (!list.length) return <p className="mono" style={{ fontSize: 12, color: 'var(--text-dim)' }}>None yet — one is written automatically when an incident resolves.</p>;
  return (
    <div>
      <ul className="mono" style={{ listStyle: 'none', padding: 0, margin: 0, fontSize: 12 }}>
        {list.map((p) => (
          <li key={p.file} style={{ borderTop: '1px solid var(--border)', padding: '6px 0' }}>
            <button className="btn" onClick={() => view(p.file)} aria-expanded={open === p.file} style={{ marginRight: 8 }}>
              {open === p.file ? 'Hide' : 'View'}
            </button>
            <b>{p.severity ?? ''}</b> {p.title} <span style={{ color: 'var(--text-dim)' }}>· {p.generated ?? ''} UTC{p.commit?.sha ? ` · committed ${p.commit.sha}` : ''}</span>
          </li>
        ))}
      </ul>
      {open && (
        <div className="mt-[8px]">
          <div className="flex gap-2">
            <button className="btn" onClick={exportMd}>Export .md</button>
            <span className="mono" style={{ fontSize: 11, color: 'var(--text-faint)', alignSelf: 'center' }}>docs/postmortems/{open}</span>
          </div>
          <pre className="mono mt-[6px]" style={{ whiteSpace: 'pre-wrap', fontSize: 12, maxHeight: 420, overflowY: 'auto', background: 'var(--bg-panel-raised)', padding: 10, borderRadius: 6 }}>{text}</pre>
        </div>
      )}
    </div>
  );
}

/** Incidents per service, mean time to detect / recover, and Kira's measured accuracy. */
export function Scoreboard() {
  const { data, error } = usePoll(getScoreboard, 30000);
  if (error && !data) return <p className="mono" role="alert" style={{ color: 'var(--signal-crit)', fontSize: 12 }}>Scoreboard unavailable: {error}</p>;
  if (!data) return <p className="mono" style={{ fontSize: 12, color: 'var(--text-dim)' }}>Loading…</p>;
  const ev = data.evaluation;
  const kpi = (label, value, note) => (
    <div style={{ border: '1px solid var(--border)', borderRadius: 6, padding: '8px 10px', minWidth: 120 }}>
      <div className="mono" style={{ fontSize: 18, fontWeight: 700 }}>{value}</div>
      <div className="mono" style={{ fontSize: 11, color: 'var(--text-dim)' }}>{label}{note ? ` · ${note}` : ''}</div>
    </div>
  );
  return (
    <div>
      <div className="flex flex-wrap gap-2">
        {kpi('incidents', data.incidents, `${data.resolved} resolved`)}
        {kpi('mean time to detect', dur(data.mttd_s), 'symptom → incident')}
        {kpi('mean time to diagnose', dur(data.mttdiag_s), 'incident → Kira')}
        {kpi('mean time to recover', dur(data.mttr_s), 'symptom → cleared')}
        {ev && kpi(`Kira accuracy (${ev.label})`, `${ev.correct}/${ev.runs} · ${ev.accuracy}%`, ev.ci95 ? `95% CI ${ev.ci95[0]}–${ev.ci95[1]}%` : null)}
      </div>
      <table className="mono mt-[8px]" style={{ width: '100%', fontSize: 12, borderCollapse: 'collapse' }}>
        <caption className="sr-only">Incidents per service</caption>
        <thead><tr style={{ color: 'var(--text-dim)', textAlign: 'left' }}><th style={{ padding: 4 }}>Service</th><th style={{ padding: 4 }}>Incidents</th><th style={{ padding: 4 }}>MTTD</th><th style={{ padding: 4 }}>MTTR</th></tr></thead>
        <tbody>
          {data.by_service.map((s) => (
            <tr key={s.service} style={{ borderTop: '1px solid var(--border)' }}>
              <td style={{ padding: 4 }}>{s.service}</td><td style={{ padding: 4 }}>{s.incidents}</td><td style={{ padding: 4 }}>{dur(s.mttd_s)}</td><td style={{ padding: 4 }}>{dur(s.mttr_s)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {ev && (
        <p className="mono" style={{ fontSize: 11, color: 'var(--text-faint)', margin: '6px 0 0' }}>
          Accuracy: {ev.parts.map((p) => `${p.label} ${p.correct}/${p.runs}`).join(' + ')}{ev.note ? ` (${ev.note})` : ''} · 4 automatic checks per run · docs/evaluation/README.md has the caveats.
        </p>
      )}
    </div>
  );
}
