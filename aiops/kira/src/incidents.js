/**
 * Automatic incident detection and investigation.
 *
 * Prometheus evaluates the alert rules in infra/k8s/base/monitoring/alerts.yaml
 * (applied by ArgoCD). Kira POLLS Prometheus's /api/v1/alerts - the cluster
 * cannot reach Kira on the host, so this is pull, not push - and runs an
 * incident lifecycle on top of the firing `Aiops*` alerts:
 *
 *   detected      an Aiops* alert is firing and no incident is open
 *   investigating Kira's investigation is running (one at a time)
 *   diagnosed     the investigation produced an answer
 *   resolved      no Aiops* alert has fired for `resolveAfterMs`
 *
 * Every transition is timestamped, so time-to-detect (fault -> detected) and
 * time-to-diagnose (detected -> diagnosed) are measured, not estimated.
 *
 * De-duplication: while an incident is open, every firing Aiops* alert is
 * attached to it rather than opening another. Cool-down: an alert that fires
 * again within `cooldownMs` of a resolution re-opens that incident instead of
 * creating a new one (a flapping alert is one incident, not five).
 *
 * Kira only DIAGNOSES. Nothing here changes the cluster.
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';

const ALERT_PREFIX = 'Aiops';

/** Firing Aiops* alerts from Prometheus's alerts API, normalised. */
export async function fetchPrometheusAlerts(prometheusUrl, fetchImpl = fetch) {
  const res = await fetchImpl(`${prometheusUrl}/api/v1/alerts`, { signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`Prometheus /api/v1/alerts -> HTTP ${res.status}`);
  const body = await res.json();
  return (body?.data?.alerts ?? [])
    .filter((a) => a.state === 'firing' && String(a.labels?.alertname ?? '').startsWith(ALERT_PREFIX))
    .map((a) => ({
      alertname: a.labels.alertname,
      service: a.labels.service ?? a.labels.job ?? a.labels.deployment ?? null,
      category: a.labels.category ?? null,
      severity: a.labels.severity ?? null,
      summary: a.annotations?.summary ?? '',
      active_at: a.activeAt ?? null,
    }));
}

/** The question an auto-investigation asks: the alerts are the user's complaint. */
export function questionFor(incident) {
  const list = incident.alerts.map((a) => `${a.alertname}${a.service ? ` on ${a.service}` : ''}: ${a.summary}`).join('; ');
  return (
    `Prometheus alert(s) are firing: ${list}. Investigate the aiops-dev namespace over the last 5 minutes ` +
    'and tell me the root cause.'
  );
}

const iso = (ms) => new Date(ms).toISOString();
const secs = (a, b) => (a && b ? Math.round((Date.parse(b) - Date.parse(a)) / 100) / 10 : null);

export function createIncidentManager({
  fetchAlerts,
  runInvestigation,
  correlate = null,
  onChange = () => {},
  onResolved = null,
  now = () => Date.now(),
  resolveAfterMs = 60_000,
  cooldownMs = 120_000,
  autoInvestigate = true,
  historyFile = null,
  keep = 50,
} = {}) {
  let history = [];
  if (historyFile && existsSync(historyFile)) {
    try { history = JSON.parse(readFileSync(historyFile, 'utf8')); } catch { history = []; }
  }
  let nextId = history.reduce((n, i) => Math.max(n, Number(String(i.id).replace(/\D/g, '')) || 0), 0) + 1;
  let open = history.find((i) => i.status !== 'resolved') ?? null;
  let lastFiringAt = open ? now() : 0;
  let investigating = false;
  const detector = { last_poll_at: null, last_error: null, polls: 0, firing: [] };

  const save = () => {
    if (historyFile) {
      mkdirSync(dirname(historyFile), { recursive: true });
      writeFileSync(historyFile, JSON.stringify(history.slice(-keep), null, 1));
    }
    onChange(snapshot());
  };

  const withDurations = (i) => i && ({
    ...i,
    time_to_diagnose_s: secs(i.detected_at, i.diagnosed_at),
    investigation_s: secs(i.investigating_at, i.diagnosed_at),
    open_for_s: secs(i.detected_at, i.resolved_at),
    first_alert_to_detect_s: secs(i.first_alert_active_at, i.detected_at),
  });

  function snapshot() {
    return {
      current: withDurations(open),
      history: history.slice(-20).reverse().map(withDurations),
      detector: { ...detector },
    };
  }

  function attach(incident, alerts) {
    for (const a of alerts) {
      const key = `${a.alertname}|${a.service}`;
      if (!incident.alerts.some((x) => `${x.alertname}|${x.service}` === key)) {
        incident.alerts.push({ ...a, first_seen: iso(now()) });
      }
    }
    incident.services = [...new Set(incident.alerts.map((a) => a.service).filter(Boolean))];
    incident.categories = [...new Set(incident.alerts.map((a) => a.category).filter(Boolean))];
    const actives = incident.alerts.map((a) => Date.parse(a.active_at)).filter(Number.isFinite);
    if (actives.length) incident.first_alert_active_at = iso(Math.min(...actives));
  }

  // State changes happen in these SYNCHRONOUS helpers, never directly after an
  // `await`: one place mutates, and nothing can interleave inside it.
  function beginInvestigation(incident, manual) {
    investigating = true;
    incident.status = incident.status === 'resolved' ? 'resolved' : 'investigating';
    incident.investigating_at = iso(now());
    incident.investigation_trigger = manual ? 'manual' : 'auto';
    save();
  }
  function finishInvestigation(incident, result, error) {
    incident.answer = error ? null : (result?.answer ?? null);
    incident.trace_file = !error && result?.trace?.file ? String(result.trace.file).split(/[\\/]/).pop() : null;
    incident.investigation_error = error ? String(error.message).slice(0, 400) : null;
    incident.diagnosed_at = iso(now());
    if (incident.status !== 'resolved') incident.status = incident.answer ? 'diagnosed' : 'detected';
    investigating = false;
    save();
  }
  function setCorrelation(incident, correlation, error) {
    incident.change_correlation = error ? { error: String(error.message).slice(0, 200) } : correlation;
    save();
  }
  function recordPoll(alerts, error) {
    detector.last_error = error ? String(error.message).slice(0, 200) : null;
    detector.firing = (alerts ?? []).map((a) => `${a.alertname}${a.service ? `/${a.service}` : ''}`);
  }

  async function investigate(incident, { manual = false } = {}) {
    if (investigating) return false;
    beginInvestigation(incident, manual);
    let result = null;
    let error = null;
    try {
      result = await runInvestigation(questionFor(incident));
    } catch (err) {
      error = err;
    }
    finishInvestigation(incident, result, error);
    return true;
  }

  /** One poll. Returns the snapshot. Never throws (errors are recorded). */
  async function tick() {
    detector.polls++;
    detector.last_poll_at = iso(now());
    let alerts = null;
    let error = null;
    try {
      alerts = await fetchAlerts();
    } catch (err) {
      error = err;
    }
    recordPoll(alerts, error);
    if (error) {
      onChange(snapshot());
      return snapshot();
    }
    return applyAlerts(alerts);
  }

  function applyAlerts(alerts) {
    if (alerts.length) {
      lastFiringAt = now();
      if (!open) {
        const last = history[history.length - 1];
        if (last && last.status === 'resolved' && now() - Date.parse(last.resolved_at) < cooldownMs) {
          open = last; // cool-down: same incident, re-opened
          open.reopened = (open.reopened ?? 0) + 1;
          open.status = open.answer ? 'diagnosed' : 'detected';
          open.resolved_at = null;
        } else {
          open = { id: `INC-${String(nextId++).padStart(4, '0')}`, status: 'detected', detected_at: iso(now()), alerts: [] };
          history.push(open);
          if (correlate) {
            // Which recent change most likely triggered it (src/changes.js).
            const inc = open;
            Promise.resolve().then(() => correlate(inc)).then((c) => setCorrelation(inc, c, null), (e) => setCorrelation(inc, null, e));
          }
        }
      }
      attach(open, alerts);
      // Still (or again) firing: not cleared. Recorded for postmortems only.
      open.last_firing_at = iso(now());
      open.cleared_at = null;
      save();
      if (autoInvestigate && open.status === 'detected' && !open.investigating_at && !investigating) {
        // Fire and forget: polling continues while Kira works.
        investigate(open);
      }
    } else if (open && now() - lastFiringAt >= resolveAfterMs) {
      open.cleared_at ??= iso(now());
      open.status = 'resolved';
      open.resolved_at = iso(now());
      const done = open;
      open = null;
      save();
      // Postmortem etc. (src/postmortem.js). Fire and forget; never blocks polling.
      if (onResolved) Promise.resolve().then(() => onResolved(withDurations(done))).catch(() => {});
    } else {
      // First poll with no alerts: the moment the symptoms cleared (recovery time).
      if (open && !open.cleared_at) {
        open.cleared_at = iso(now());
        save();
        return snapshot();
      }
      onChange(snapshot());
    }
    return snapshot();
  }

  let timer = null;
  return {
    tick,
    snapshot,
    /** Manual "investigate again" for an incident (current or past). */
    investigateNow(id) {
      const incident = history.find((i) => i.id === id);
      if (!incident) return Promise.reject(new Error(`no incident ${id}`));
      if (investigating) return Promise.reject(new Error('an investigation is already running'));
      return investigate(incident, { manual: true });
    },
    start(pollMs = 15000) {
      if (timer) return;
      const loop = async () => { await tick(); timer = setTimeout(loop, pollMs); };
      timer = setTimeout(loop, 0);
    },
    stop() { clearTimeout(timer); timer = null; },
    get investigating() { return investigating; },
  };
}
