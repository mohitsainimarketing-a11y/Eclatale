import React, { useState } from 'react';
import { adminCall, fmtDate, getAdminRole } from './adminApi';
import { useAdminList } from './useAdminList';
import { ConfirmDialog, State, Table, Td, Th } from './ui';

const DOT: Record<string, string> = { green: 'bg-green-500', amber: 'bg-amber-400', red: 'bg-red-500', unknown: 'bg-gray-300' };
const WORD: Record<string, string> = { green: 'All good', amber: 'Needs a look', red: 'Problem', unknown: 'No data' };
const Light = ({ v }: { v: string }) => (<span className="inline-flex items-center gap-2"><span className={`inline-block w-3 h-3 rounded-full ${DOT[v] || DOT.unknown}`} aria-hidden="true" /><span className="text-xs font-semibold">{WORD[v] || WORD.unknown}</span></span>);

export default function HealthScreen() {
  const [rev, setRev] = useState(0);
  const { data, loading, error, reload } = useAdminList<any>('health', { rev });
  const isAdmin = getAdminRole() === 'admin';
  const [pending, setPending] = useState<null | { name: string; action: 'pause' | 'resume' | 'run' }>(null);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState(''); const [ok, setOk] = useState('');

  const confirm = async () => {
    if (!pending) return;
    setBusy(true); setErr('');
    try {
      const r = pending.action === 'run' ? await adminCall('cron-run', { name: pending.name }) : await adminCall('cron-set-active', { name: pending.name, active: pending.action === 'resume' });
      setOk(r.note || 'Done.'); setPending(null); setRev(x => x + 1);
    } catch (e: any) { setErr(e.message); }
    setBusy(false);
  };
  const words = { pause: 'Pause', resume: 'Resume', run: 'Run now' };
  const effect = (a: string, n: string) => a === 'pause' ? `${n} will stop running until you resume it.` : a === 'resume' ? `${n} will start running on its schedule again.` : `${n} starts right now, in addition to its normal schedule.`;

  return (
    <div>
      <State loading={loading && !data} error={error} empty={false} onRetry={reload} />
      {data && (<>
        <div className="card p-4 flex items-center justify-between mb-4">
          <div className="flex items-center gap-3"><span className={`inline-block w-4 h-4 rounded-full ${DOT[data.overall]}`} aria-hidden="true" /><p className="font-extrabold text-brand-dark">{WORD[data.overall]}</p></div>
          <button className="underline text-sm" onClick={() => setRev(x => x + 1)}>Refresh</button>
        </div>
        <div className="grid sm:grid-cols-2 gap-3 mb-6">
          {data.checks.map((c: any) => (
            <div key={c.name} className="card p-3"><div className="flex items-center justify-between"><p className="font-semibold text-sm">{c.name}</p><Light v={c.light} /></div><p className="text-xs text-brand-muted mt-1">{c.detail}</p></div>
          ))}
        </div>
        <h3 className="font-bold mb-2">Scheduled jobs</h3>
        {ok && <p className="text-sm text-green-700 mb-2" role="status">{ok}</p>}
        <Table><thead><tr><Th>Job</Th><Th>Schedule</Th><Th>Last run</Th><Th>Took</Th><Th>Result</Th><Th>State</Th>{isAdmin && <Th />}</tr></thead>
          <tbody>{data.jobs.map((j: any) => (
            <tr key={j.jobname}><Td>{j.jobname.replace('eclatale-', '')}</Td><Td className="font-mono text-xs">{j.schedule}</Td><Td>{j.last_start ? fmtDate(j.last_start) : 'Not yet'}</Td>
              <Td>{j.last_duration_ms != null ? `${j.last_duration_ms} ms` : ''}</Td><Td className="max-w-xs truncate">{j.last_status || ''}{j.last_status === 'failed' && j.last_message ? `: ${j.last_message}` : ''}</Td>
              <Td><Light v={j.light} />{!j.active && <span className="ml-2 text-xs text-amber-700">Paused</span>}</Td>
              {isAdmin && <Td><button className="underline text-sm mr-3" onClick={() => setPending({ name: j.jobname, action: j.active ? 'pause' : 'resume' })}>{j.active ? 'Pause' : 'Resume'}</button>
                <button className="underline text-sm" onClick={() => setPending({ name: j.jobname, action: 'run' })}>Run now</button></Td>}</tr>))}</tbody></Table>
        <p className="text-xs text-brand-muted mt-3">{data.notYetMeasured}</p>
      </>)}
      {pending && (
        <ConfirmDialog title={`${words[pending.action]} job`} confirmLabel={words[pending.action]} busy={busy} danger={pending.action === 'pause'} onConfirm={confirm} onCancel={() => { if (!busy) setPending(null); }}>
          <p className="font-semibold">{pending.name}</p><p>{effect(pending.action, pending.name.replace('eclatale-', ''))}</p>
          {err && <p className="text-red-600" role="alert">{err}</p>}
        </ConfirmDialog>
      )}
    </div>
  );
}
