import { useEffect, useRef, useState } from 'react';
import { previewRollback } from '../lib/api.js';

/**
 * Human approval for a rollback. Shows EXACTLY what will be reverted - the
 * server's own preview (commit, files, changed lines, policy) - and only then
 * offers the button. The revert is a new Git commit delivered by ArgoCD;
 * nothing is reset or force-pushed, and Kira never triggers this by itself.
 */
export default function RollbackDialog({ sha, onConfirm, onClose, busy }) {
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState(null);
  const cancelRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    previewRollback(sha).then((p) => !cancelled && setPreview(p)).catch((e) => !cancelled && setError(e.message));
    cancelRef.current?.focus();
    const onKey = (e) => { if (e.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => { cancelled = true; window.removeEventListener('keydown', onKey); };
  }, [sha, onClose, busy]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="rollback-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'rgba(0,0,0,0.55)' }}
    >
      <div className="panel-box" style={{ maxWidth: 720, width: '100%', maxHeight: '90vh', overflowY: 'auto', background: 'var(--bg-panel)' }}>
        <h3 id="rollback-title" style={{ marginTop: 0 }}>Roll back {sha.slice(0, 7)}?</h3>
        {error && <p role="alert" style={{ color: 'var(--signal-crit)' }}>Could not load the preview: {error}</p>}
        {!preview && !error && <p className="mono" style={{ fontSize: 12 }}>Loading exactly what would be reverted…</p>}
        {preview && (
          <>
            <p className="mono" style={{ fontSize: 12.5 }}>
              <b>{preview.short}</b> {preview.subject}
              <br />
              by {preview.author} · {new Date(preview.committed_at).toLocaleString('en-GB')}
              {preview.deployments?.length ? <> · touches {preview.deployments.join(', ')}</> : null}
            </p>
            <p style={{ fontSize: 12.5 }}>
              A <b>new commit</b> reverting these lines will be pushed to <code>main</code>; ArgoCD then applies it.
              Nothing is reset or force-pushed.
            </p>
            <div className="mono" style={{ fontSize: 11.5 }}>Files: {preview.files.join(', ')}</div>
            <pre
              className="mono"
              style={{ fontSize: 11.5, whiteSpace: 'pre-wrap', background: 'var(--bg-panel-raised)', padding: 10, borderRadius: 6, maxHeight: 260, overflowY: 'auto' }}
              aria-label="Lines the rollback reverts"
            >
              {preview.diff.lines.map((l) => (l.startsWith('+') ? `will remove: ${l.slice(1)}` : `will restore: ${l.slice(1)}`)).join('\n')}
              {preview.diff.truncated ? `\n… ${preview.diff.truncated} more line(s)` : ''}
            </pre>
            {!preview.allowed && (
              <p role="alert" style={{ color: 'var(--signal-crit)', fontSize: 12.5 }}>Not allowed: {preview.reason}</p>
            )}
          </>
        )}
        <div className="flex justify-end gap-2 mt-[12px]">
          <button ref={cancelRef} className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button
            className="btn btn-danger"
            onClick={() => onConfirm(sha)}
            disabled={busy || !preview?.allowed}
          >
            {busy ? 'Rolling back…' : `Revert ${sha.slice(0, 7)}`}
          </button>
        </div>
      </div>
    </div>
  );
}
