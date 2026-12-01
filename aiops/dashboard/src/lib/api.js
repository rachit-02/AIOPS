/**
 * API client for the Kira dashboard server.
 *
 * Every value the UI renders comes from here — there is no mock data path and
 * no fallback sample payload, deliberately. A dashboard that silently degrades
 * to plausible-looking fake numbers when its backend dies is worse than one
 * that shows an error, because you cannot tell the difference from the screen.
 */

export async function getSystem(range = '15m') {
  const res = await fetch(`/api/system?range=${encodeURIComponent(range)}`);
  if (!res.ok) throw new Error(`system: ${res.status} ${await res.text()}`);
  return res.json();
}

export async function getServiceDetail(id, range = '15m') {
  const res = await fetch(`/api/service/${encodeURIComponent(id)}?range=${encodeURIComponent(range)}`);
  if (!res.ok) throw new Error(`service: ${res.status}`);
  return res.json();
}

/** Automatically detected incidents: { current, history, detector }. */
export async function getIncidents() {
  const res = await fetch('/api/incidents');
  if (!res.ok) throw new Error(`incidents: ${res.status}`);
  return res.json();
}

/** Re-run Kira on an incident. */
export async function investigateIncident(id) {
  const res = await fetch(`/api/incidents/${encodeURIComponent(id)}/investigate`, { method: 'POST' });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `investigate: ${res.status}`);
  return body;
}

/** Ask Kira to DRAFT a code fix for a code-bug incident (never applied). */
export async function suggestFix(id) {
  const res = await fetch(`/api/incidents/${encodeURIComponent(id)}/suggest-fix`, { method: 'POST' });
  const body = await res.json().catch(() => ({}));
  if (!res.ok && res.status !== 409) throw new Error(body.error || `suggest-fix: ${res.status}`);
  return body;
}

/** What rolling back <sha> would revert, and whether it is allowed. */
export async function previewRollback(sha) {
  const res = await fetch(`/api/rollback/${encodeURIComponent(sha)}`);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `preview: ${res.status}`);
  return body;
}

/** Human-approved rollback (git revert + push + ArgoCD), streamed as stages. */
export const rollbackChange = (sha, onEvent, opts) =>
  streamPost(`/api/rollback/${encodeURIComponent(sha)}`, {}, onEvent, opts);

export async function getIncidentHistory() {
  const res = await fetch('/api/incident/history');
  if (!res.ok) throw new Error(`history: ${res.status}`);
  return (await res.json()).events;
}

/**
 * Read a Server-Sent Events stream from a POST request.
 *
 * The browser's EventSource only does GET and cannot send a body, so the
 * stream is parsed by hand off fetch(). Events arrive as
 *   event: <name>\ndata: <json>\n\n
 * and the trailing incomplete chunk is carried into the next read — without
 * that, a tool result split across two network packets is silently dropped.
 */
export async function streamPost(url, body, onEvent, { signal } = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok || !res.body) throw new Error(`${url}: ${res.status}`);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let split;
    while ((split = buffer.indexOf('\n\n')) !== -1) {
      const frame = buffer.slice(0, split);
      buffer = buffer.slice(split + 2);

      let event = 'message';
      const dataLines = [];
      for (const line of frame.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
      }
      if (!dataLines.length) continue;
      try {
        onEvent(event, JSON.parse(dataLines.join('\n')));
      } catch {
        // A malformed frame should not kill the whole stream.
      }
    }
  }
}

export const setIncident = (enabled, onEvent, opts) =>
  streamPost('/api/incident', { enabled }, onEvent, opts);

/** The fault catalogue (F1-F6) plus what the cluster and Git say is armed. */
export async function getFaults() {
  const res = await fetch('/api/faults');
  if (!res.ok) throw new Error(`/api/faults -> ${res.status}`);
  return res.json();
}

/** Arm fault `id` ('F1'..'F6') or disarm ('none'); streamed pipeline stages. */
export const setFault = (id, onEvent, opts) =>
  id === 'none'
    ? streamPost('/api/faults/disarm', {}, onEvent, opts)
    : streamPost(`/api/faults/${encodeURIComponent(id)}/arm`, {}, onEvent, opts);

export const investigate = (question, onEvent, opts) =>
  streamPost('/api/kira/investigate', { question }, onEvent, opts);

// ---- Reliability: error budgets, postmortems, scoreboard (src/reliability.js) ----
async function getJson(url, what) {
  const res = await fetch(url);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `${what}: ${res.status}`);
  return body;
}
export const getSlo = () => getJson('/api/slo', 'slo');
export const getScoreboard = () => getJson('/api/scoreboard', 'scoreboard');
export const getPostmortems = () => getJson('/api/postmortems', 'postmortems');
export async function getPostmortem(file) {
  const res = await fetch(`/api/postmortems/${encodeURIComponent(file)}`);
  if (!res.ok) throw new Error(`postmortem: ${res.status}`);
  return res.text();
}
