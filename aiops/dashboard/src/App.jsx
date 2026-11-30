import { useCallback, useEffect, useRef, useState } from 'react';
import Header from './components/Header.jsx';
import ServiceRail from './components/ServiceRail.jsx';
import CenterPanel from './components/CenterPanel.jsx';
import KiraPanel from './components/KiraPanel.jsx';
import CommandPalette from './components/CommandPalette.jsx';
import Toasts from './components/Toasts.jsx';
import { getSystem, getServiceDetail, getIncidentHistory, getFaults, setFault, getIncidents, investigateIncident, rollbackChange } from './lib/api.js';
import RollbackDialog from './components/RollbackDialog.jsx';

const POLL_MS = 5000;

export default function App() {
  const [system, setSystem] = useState(null);
  const [detail, setDetail] = useState(null);
  const [history, setHistory] = useState([]);
  const [incidents, setIncidents] = useState({ current: null, history: [] });
  const [rollbackSha, setRollbackSha] = useState(null);
  const prevAutoIncident = useRef(undefined);
  const [selected, setSelected] = useState('order');
  const [error, setError] = useState(null);
  const [theme, setTheme] = useState(() => {
    // Precedence: explicit ?theme= in the URL, then a stored choice, then the
    // OS preference. The query param makes the theme deep-linkable (useful for
    // sharing a view, and for driving a headless screenshot); the OS default
    // means a light-mode user is not ambushed by a full-bleed dark panel.
    const fromUrl = new URLSearchParams(location.search).get('theme');
    if (fromUrl === 'light' || fromUrl === 'dark') return fromUrl;
    const stored = localStorage.getItem('aiops-theme');
    if (stored === 'light' || stored === 'dark') return stored;
    return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  });
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [toasts, setToasts] = useState([]);
  const [incidentBusy, setIncidentBusy] = useState(false);
  const [faults, setFaults] = useState([]);
  const [pipelineStage, setPipelineStage] = useState(null);

  const prevIncident = useRef(null);
  const toastId = useRef(0);

  const pushToast = useCallback((message, crit = false) => {
    const id = ++toastId.current;
    setToasts((t) => [...t, { id, message, crit }]);
  }, []);
  const dismissToast = useCallback((id) => setToasts((t) => t.filter((x) => x.id !== id)), []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme === 'light' ? 'light' : '';
    localStorage.setItem('aiops-theme', theme);
  }, [theme]);

  // ---- telemetry polling -------------------------------------------------
  // Polling, not a websocket: the data source is Prometheus, which is itself a
  // polling system on a 15s scrape. A push channel would deliver the same
  // numbers with more moving parts and a reconnect problem to solve.
  const refresh = useCallback(async () => {
    try {
      const s = await getSystem('15m');
      setSystem(s);
      setError(null);

      // Toast only on a genuine TRANSITION, never on the first load — landing
      // on an already-broken system should not fire an "incident started" alert
      // for something that happened an hour ago.
      // Track WHICH fault is armed, so switching F2 -> F5 is also a transition.
      const active = s.incident?.fault?.id ?? 'none';
      if (prevIncident.current !== null && prevIncident.current !== active) {
        pushToast(
          active !== 'none' ? `Fault armed: ${s.incident.fault.label}` : 'Fault disarmed',
          active !== 'none',
        );
        getIncidentHistory().then(setHistory).catch(() => {});
      }
      prevIncident.current = active;

      // Automatic incidents (Kira's alert poller). Toast when a NEW one opens.
      const inc = await getIncidents().catch(() => null);
      if (inc) {
        setIncidents(inc);
        const id = inc.current?.id ?? null;
        if (prevAutoIncident.current !== undefined && id && id !== prevAutoIncident.current) {
          pushToast(`Incident ${id} detected${inc.current.services?.length ? ` on ${inc.current.services.join(', ')}` : ''} — Kira is investigating`, true);
        }
        prevAutoIncident.current = id;
      }
    } catch (err) {
      setError(err.message);
    }
  }, [pushToast]);

  // Human-approved rollback: the dialog shows the preview; this runs only on confirm.
  const confirmRollback = useCallback(
    async (sha) => {
      if (incidentBusy) return;
      setIncidentBusy(true);
      setPipelineStage('local');
      try {
        let failed = null;
        await rollbackChange(sha, (event, data) => {
          if (event === 'stage') setPipelineStage(data.stage);
          else if (event === 'error') failed = data.message;
        });
        if (failed) pushToast(`Rollback failed: ${failed}`, true);
        else pushToast(`Rolled back ${sha.slice(0, 7)} - ArgoCD is applying the revert`, false);
        await refresh();
        await getIncidentHistory().then(setHistory).catch(() => {});
      } catch (err) {
        pushToast(`Rollback failed: ${err.message}`, true);
      } finally {
        setIncidentBusy(false);
        setRollbackSha(null);
        setTimeout(() => setPipelineStage(null), 2500);
      }
    },
    [incidentBusy, pushToast, refresh],
  );

  const onInvestigateIncident = useCallback(
    async (id) => {
      try {
        await investigateIncident(id);
        pushToast(`Kira is re-investigating ${id}`, false);
        refresh();
      } catch (err) {
        pushToast(`Could not start the investigation: ${err.message}`, true);
      }
    },
    [pushToast, refresh],
  );

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, POLL_MS);
    return () => clearInterval(t);
  }, [refresh]);

  useEffect(() => {
    getIncidentHistory().then(setHistory).catch(() => {});
    getFaults().then((r) => setFaults(r.faults ?? [])).catch(() => {});
  }, []);

  useEffect(() => {
    let cancelled = false;
    getServiceDetail(selected, '15m')
      .then((d) => !cancelled && setDetail(d))
      .catch(() => !cancelled && setDetail(null));
    return () => {
      cancelled = true;
    };
  }, [selected, system?.at]);

  // ---- fault arm / disarm ------------------------------------------------
  // id: 'F1'..'F6' to arm (replacing any armed fault), 'none' to disarm.
  const changeFault = useCallback(
    async (id) => {
      if (incidentBusy) return;
      setIncidentBusy(true);
      setPipelineStage('local');
      const target = faults.find((f) => f.id === id)?.service ?? system?.incident?.fault?.service;
      if (target) setSelected(target);
      try {
        await setFault(id, (event, data) => {
          if (event === 'stage') setPipelineStage(data.stage);
          else if (event === 'error') {
            pushToast(`Fault change failed: ${data.message}`, true);
            setError(data.message);
          }
        });
        await refresh();
        await getIncidentHistory().then(setHistory).catch(() => {});
      } catch (err) {
        pushToast(`Fault change failed: ${err.message}`, true);
      } finally {
        setIncidentBusy(false);
        // Hold the completed pipeline briefly so the final stage is readable,
        // rather than snapping back the instant the request resolves.
        setTimeout(() => setPipelineStage(null), 2500);
      }
    },
    [incidentBusy, pushToast, refresh, faults, system],
  );
  // Legacy name used by the palette / older call sites: true = arm F1.
  const toggleIncident = useCallback((enabled) => changeFault(enabled ? 'F1' : 'none'), [changeFault]);

  const askKira = useCallback((q) => {
    window.dispatchEvent(new CustomEvent('kira:ask', { detail: q }));
  }, []);

  // ?ask=<question> starts an investigation on load, so a demo can be a single
  // shareable URL rather than a sequence of clicks. Fires once: the ref guard
  // matters because StrictMode deliberately double-invokes effects in dev, and
  // without it every dev reload would start two concurrent investigations.
  const autoAsked = useRef(false);
  useEffect(() => {
    const q = new URLSearchParams(location.search).get('ask');
    if (!q) return;
    // The guard is checked INSIDE the timer, not before scheduling it.
    // StrictMode mounts, cleans up, then re-mounts: setting the flag up front
    // meant the first pass scheduled a timer, the cleanup cancelled it, and the
    // second pass bailed on the flag — so it never fired at all.
    const t = setTimeout(() => {
      if (autoAsked.current) return;
      autoAsked.current = true;
      askKira(q);
    }, 600);
    return () => clearTimeout(t);
  }, [askKira]);

  // ---- global shortcuts --------------------------------------------------
  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((o) => !o);
      } else if (e.key === 'Escape') {
        setPaletteOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const services = system?.services ?? [];
  const svc = services.find((s) => s.id === selected) ?? services[0];

  const actions = {
    toggleIncident,
    changeFault,
    toggleTheme: () => setTheme((t) => (t === 'light' ? 'dark' : 'light')),
    askKira,
    refresh,
    selectService: setSelected,
  };

  return (
    <>
      <Header
        system={system}
        theme={theme}
        stale={Boolean(error)}
        incidentBusy={incidentBusy}
        faults={faults}
        onChangeFault={changeFault}
        onToggleTheme={actions.toggleTheme}
        onOpenPalette={() => setPaletteOpen(true)}
      />

      {error && (
        <div
          className="mono px-[22px] py-2"
          style={{
            background: 'var(--bg-panel-raised)',
            borderBottom: '1px solid var(--signal-crit)',
            color: 'var(--signal-crit)',
            fontSize: 12,
          }}
        >
          {error} — is the API running? `cd aiops/kira && npm run server`
        </div>
      )}

      {/* 1px gaps over a border-coloured background give true hairline
          dividers between the three regions. */}
      <div
        className="grid min-h-[calc(100vh-62px)] grid-cols-1 lg:grid-cols-[230px_1fr_360px]"
        style={{ gap: 1, background: 'var(--border)' }}
      >
        {system ? (
          <>
            <ServiceRail services={services} selected={selected} onSelect={setSelected} />
            <CenterPanel
              svc={svc}
              system={system}
              detail={detail}
              history={history}
              pipelineStage={pipelineStage}
              incidentActive={system.incident?.active}
              incidents={incidents}
              onInvestigateIncident={onInvestigateIncident}
              onRollback={setRollbackSha}
            />
          </>
        ) : (
          <>
            <div style={{ background: 'var(--bg-panel)' }} />
            <div className="mono p-6" style={{ background: 'var(--bg-panel)', color: 'var(--text-faint)', fontSize: 12.5 }}>
              {error ? 'Waiting for the API…' : 'Reading telemetry from Prometheus, Loki and the Kubernetes API…'}
            </div>
          </>
        )}

        <KiraPanel provider={system?.provider} onToast={pushToast} />
      </div>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        services={services}
        incidentActive={system?.incident?.active}
        activeFault={system?.incident?.fault ?? null}
        faults={faults}
        incidentBusy={incidentBusy}
        actions={actions}
      />

      {rollbackSha && (
        <RollbackDialog sha={rollbackSha} busy={incidentBusy} onConfirm={confirmRollback} onClose={() => setRollbackSha(null)} />
      )}

      <Toasts toasts={toasts} onDismiss={dismissToast} />
    </>
  );
}
