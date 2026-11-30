import { useState } from 'react';
import { suggestFix } from '../lib/api';

/**
 * Automatically detected incident (Kira's alert poller, src/incidents.js).
 *
 * Appears on its own when a Prometheus alert fires - no button. Shows the
 * lifecycle as a timeline with the measured durations, the alerts that opened
 * it, and Kira's diagnosis once it lands. "Investigate again" re-runs Kira.
 */
const STAGES = [
  ['detected', 'Detected', 'detected_at'],
  ['investigating', 'Investigating', 'investigating_at'],
  ['diagnosed', 'Diagnosed', 'diagnosed_at'],
  ['resolved', 'Resolved', 'resolved_at'],
];

const clock = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-GB') : '—');
const dur = (s) => (s === null || s === undefined ? '' : s < 60 ? `${Math.round(s)} s` : `${Math.floor(s / 60)} m ${Math.round(s % 60)} s`);

function Timeline({ incident }) {
  return (
    <ol className="flex flex-wrap items-stretch gap-[6px] m-0 p-0" style={{ listStyle: 'none' }} aria-label="Incident timeline">
      {STAGES.map(([key, label, field], i) => {
        const at = incident[field];
        const current = incident.status === key;
        const done = Boolean(at);
        return (
          <li
            key={key}
            className="mono"
            aria-current={current ? 'step' : undefined}
            style={{
              flex: '1 1 110px', padding: '8px 10px', borderRadius: 6, fontSize: 11.5,
              border: `1px solid ${current ? 'var(--signal-warn)' : done ? 'var(--border-strong)' : 'var(--border)'}`,
              background: current ? 'var(--bg-panel-raised)' : 'transparent',
              color: done ? 'var(--text)' : 'var(--text-faint)',
            }}
          >
            <div style={{ fontWeight: 700 }}>
              {i + 1}. {label}
              {current && key === 'investigating' && <span className="kira-pulse" aria-hidden="true"> ●</span>}
            </div>
            <div>{clock(at)}</div>
          </li>
        );
      })}
    </ol>
  );
}

function Correlation({ c, onRollback }) {
  if (!c) return <div className="mono" style={{ fontSize: 11.5, color: 'var(--text-faint)' }}>Checking recent deploys…</div>;
  if (c.error) return <div className="mono" style={{ fontSize: 11.5, color: 'var(--text-faint)' }}>Deploy history unavailable: {c.error}</div>;
  if (!c.likely) {
    return (
      <div className="mono" style={{ fontSize: 12 }}>
        <b>Likely triggering change:</b> none — {c.note}.
      </div>
    );
  }
  const l = c.likely;
  return (
    <div className="mono" style={{ fontSize: 12 }}>
      <b>Likely triggering change:</b> <code>{l.short}</code> {l.subject}
      <div style={{ color: 'var(--text-dim)' }}>
        deployed {dur(c.gap_s)} before the first alert
        {c.matched_service ? <> · touches {c.matched_service}, which is alerting</> : null}
      </div>
      <pre className="mono" style={{ fontSize: 11, whiteSpace: 'pre-wrap', margin: '6px 0', color: 'var(--text-dim)' }}>
        {l.diff.lines.slice(0, 6).join('\n')}
        {l.diff.lines.length > 6 || l.diff.truncated ? '\n…' : ''}
      </pre>
      {c.rollback?.allowed ? (
        <button className="btn btn-danger" onClick={() => onRollback(l.sha)}>Roll back {l.short}…</button>
      ) : (
        <span style={{ color: 'var(--text-faint)' }}>Rollback not offered: {c.rollback?.reason}</span>
      )}
    </div>
  );
}

const isCodeBug = (i) => /\*\*Category:\*\*\s*code-bug/i.test(i?.answer ?? '') || (i?.categories ?? []).includes('code-bug');

/**
 * Kira drafts a diff for a code-bug incident; a HUMAN reviews it. Nothing is
 * applied, committed or pushed - the panel says so, and shows whether the
 * draft would even apply (git apply --check).
 */
function SuggestedFix({ incident }) {
  const [state, setState] = useState({ phase: 'idle' });
  if (!incident.answer || !isCodeBug(incident)) return null;
  const run = async () => {
    setState({ phase: 'loading' });
    try {
      setState({ phase: 'done', r: await suggestFix(incident.id) });
    } catch (err) {
      setState({ phase: 'error', error: err.message });
    }
  };
  const r = state.r;
  return (
    <div className="mt-[10px]" style={{ borderTop: '1px solid var(--border)', paddingTop: 8 }}>
      <div className="flex flex-wrap items-center gap-2">
        <button className="btn" onClick={run} disabled={state.phase === 'loading'}>
          {state.phase === 'loading' ? 'Kira is drafting a fix…' : r ? 'Draft again' : 'Draft a fix for review'}
        </button>
        <span className="mono" style={{ fontSize: 11, color: 'var(--text-faint)' }}>
          code-bug only · a draft for a human — Kira never applies, commits or pushes it
        </span>
      </div>
      {state.phase === 'error' && <p className="mono" role="alert" style={{ fontSize: 12, color: 'var(--signal-crit)' }}>{state.error}</p>}
      {r && r.status !== 'ok' && (
        <p className="mono" role="status" style={{ fontSize: 12, color: 'var(--text-dim)' }}>No draft: {r.reason}</p>
      )}
      {r?.status === 'ok' && (
        <div className="mt-[8px]">
          <div className="mono" style={{ fontSize: 11.5, color: 'var(--text-dim)' }}>
            {r.file}:{r.line}{r.function ? ` in ${r.function}()` : ''} · error: {r.error} ·{' '}
            <b style={{ color: r.applies ? 'var(--signal-ok)' : 'var(--signal-warn)' }}>
              {r.applies ? 'applies cleanly (git apply --check)' : `does not apply as-is: ${r.apply_error ?? 'unknown'}`}
            </b>
          </div>
          <pre className="mono mt-[6px]" aria-label="Suggested diff" style={{ whiteSpace: 'pre-wrap', fontSize: 12, maxHeight: 300, overflowY: 'auto', background: 'var(--bg-panel-raised)', padding: 10, borderRadius: 6 }}>
            {r.diff.split('\n').map((line, i) => (
              <span key={i} style={{ display: 'block', color: line.startsWith('+') && !line.startsWith('+++') ? 'var(--signal-ok)' : line.startsWith('-') && !line.startsWith('---') ? 'var(--signal-crit)' : undefined }}>{line || ' '}</span>
            ))}
          </pre>
          {r.explanation && <p style={{ fontSize: 12, margin: '4px 0' }}>{r.explanation}</p>}
          <p className="mono" style={{ fontSize: 11, color: 'var(--text-faint)', margin: 0 }}>{r.note}</p>
        </div>
      )}
    </div>
  );
}

export function IncidentCard({ incident, onInvestigate, onRollback, busy }) {
  const [open, setOpen] = useState(true);
  if (!incident) return null;
  const severity = incident.status === 'resolved' ? 'ok' : 'crit';
  return (
    <section
      className="panel-box"
      role="region"
      aria-label={`Incident ${incident.id}`}
      style={{ borderColor: severity === 'crit' ? 'var(--signal-crit)' : 'var(--border)' }}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 style={{ margin: 0 }}>
          <span style={{ color: severity === 'crit' ? 'var(--signal-crit)' : 'var(--signal-ok)' }}>●</span>{' '}
          {incident.id} — auto-detected{incident.services?.length ? ` on ${incident.services.join(', ')}` : ''}
        </h3>
        <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-dim)' }}>
          {incident.status.toUpperCase()}
          {incident.reopened ? ` · re-opened ×${incident.reopened}` : ''}
        </span>
      </div>

      <div className="mt-[10px]">
        <Timeline incident={incident} />
      </div>
      <div className="mono mt-[8px]" style={{ fontSize: 11.5, color: 'var(--text-dim)' }}>
        {incident.first_alert_to_detect_s !== null && <>alert pending→detected {dur(incident.first_alert_to_detect_s)} · </>}
        {incident.time_to_diagnose_s !== null ? <>detected→diagnosed {dur(incident.time_to_diagnose_s)}</> : 'diagnosis pending'}
        {incident.open_for_s !== null && <> · open for {dur(incident.open_for_s)}</>}
      </div>

      <ul className="mono mt-[10px] mb-0 pl-[18px]" style={{ fontSize: 12 }} aria-label="Firing alerts">
        {incident.alerts.map((a) => (
          <li key={`${a.alertname}|${a.service}`}>
            <b>{a.alertname}</b>
            {a.service ? ` · ${a.service}` : ''} — {a.summary}
          </li>
        ))}
      </ul>

      <div className="mt-[10px]" style={{ borderTop: '1px solid var(--border)', paddingTop: 8 }}>
        <Correlation c={incident.change_correlation} onRollback={onRollback} />
      </div>

      {incident.investigation_error && (
        <p className="mono" role="alert" style={{ fontSize: 12, color: 'var(--signal-crit)' }}>
          Investigation failed: {incident.investigation_error}
        </p>
      )}

      {incident.answer && (
        <div className="mt-[10px]">
          <button className="btn" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
            {open ? 'Hide' : 'Show'} Kira&apos;s diagnosis
          </button>
          {open && (
            <pre
              className="mono mt-[8px]"
              style={{ whiteSpace: 'pre-wrap', fontSize: 12, maxHeight: 340, overflowY: 'auto', background: 'var(--bg-panel-raised)', padding: 10, borderRadius: 6 }}
            >
              {incident.answer}
            </pre>
          )}
          {incident.trace_file && (
            <div className="mono" style={{ fontSize: 11, color: 'var(--text-faint)' }}>trace: aiops/kira/traces/{incident.trace_file}</div>
          )}
        </div>
      )}

      <SuggestedFix incident={incident} />

      <div className="mt-[10px] flex gap-2">
        <button className="btn" onClick={() => onInvestigate(incident.id)} disabled={busy || incident.status === 'investigating'}>
          {incident.status === 'investigating' ? 'Kira is investigating…' : 'Investigate again'}
        </button>
      </div>
    </section>
  );
}

export function AutoIncidentHistory({ incidents }) {
  if (!incidents?.length) {
    return <div className="mono" style={{ fontSize: 12, color: 'var(--text-faint)' }}>No incidents detected yet.</div>;
  }
  return (
    <div>
      {incidents.slice(0, 8).map((i) => (
        <div
          key={i.id}
          className="mono flex items-start justify-between gap-[10px] py-[6px]"
          style={{ fontSize: 12, color: 'var(--text-dim)', borderBottom: '1px solid var(--border)' }}
        >
          <span className="min-w-0">
            <b>{i.id}</b> {i.services?.join(', ') || '—'} · {i.categories?.join(', ')}
            <span className="block" style={{ color: 'var(--text-faint)', fontSize: 11 }}>
              {i.status}
              {i.time_to_diagnose_s !== null ? ` · diagnosed in ${dur(i.time_to_diagnose_s)}` : ''}
              {i.open_for_s !== null ? ` · open ${dur(i.open_for_s)}` : ''}
            </span>
          </span>
          <span className="shrink-0" style={{ color: 'var(--text-faint)' }}>{clock(i.detected_at)}</span>
        </div>
      ))}
    </div>
  );
}
