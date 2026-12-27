import React, { useState } from 'react';
import { adminCall, fmtDate } from './adminApi';

const STEP: Record<string, string> = {
  measure_edits: 'Measuring edits', health: 'Health snapshot', segments: 'Segment counts', cohorts: 'Weekly cohorts', ai_quality: 'AI quality', purge: 'Clean up',
};

/** When the nightly job last ran, what failed if anything, and a button to run it now. Running it is written to the audit log. */
export default function NightlyStatus({ lastRun, onDone }: { lastRun: any; onDone: () => void }) {
  const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const run = async () => { setBusy(true); setErr(''); try { await adminCall('nightly-run'); onDone(); } catch (e: any) { setErr(e.message); } setBusy(false); };
  const failed: string[] = lastRun && !lastRun.ok ? Object.entries(lastRun.steps || {}).filter(([, s]: any) => !s.ok).map(([k]) => STEP[k] || k) : [];
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-brand-muted mb-3">
      <span>
        {lastRun ? `Stored numbers were last rebuilt ${fmtDate(lastRun.at)}.` : 'The nightly job has not run yet, so stored numbers fill in after its first run.'}
        {failed.length > 0 && <span className="text-red-600" role="alert"> These steps failed: {failed.join(', ')}.</span>}
      </span>
      <button className="underline disabled:opacity-50" disabled={busy} onClick={run}>{busy ? 'Running...' : 'Run now (logged)'}</button>
      {err && <span className="text-red-600" role="alert">{err}</span>}
    </div>
  );
}
