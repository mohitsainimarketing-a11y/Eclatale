import React from 'react';
import { fmtDate } from './adminApi';
import { useAdminList } from './useAdminList';
import { Badge, State, Table, Td, Th } from './ui';

const TONE = { ok: 'green', warn: 'amber', fail: 'red' } as const;
const LABEL = { ok: 'Pass', warn: 'Review', fail: 'Fail' } as const;

export default function SecurityScreen() {
  const { data, loading, error, reload } = useAdminList<any>('security-review', {});
  return (
    <div>
      <State loading={loading && !data} error={error} empty={false} onRetry={reload} />
      {data && (<>
        <div className="grid grid-cols-3 gap-3 mb-4">
          <div className="card p-4"><p className="text-xs font-semibold text-brand-muted uppercase">Checks failing</p><p className="text-2xl font-extrabold">{data.summary.fail}</p></div>
          <div className="card p-4"><p className="text-xs font-semibold text-brand-muted uppercase">To review</p><p className="text-2xl font-extrabold">{data.summary.warn}</p></div>
          <div className="card p-4"><p className="text-xs font-semibold text-brand-muted uppercase">Staff accounts</p><p className="text-2xl font-extrabold">{data.staff.length}</p></div>
        </div>

        <h3 className="font-bold mb-2">Who has admin access</h3>
        <Table><thead><tr><Th>Person</Th><Th>Role</Th><Th>Authenticator</Th><Th>Last sign in</Th><Th>Sessions</Th><Th>Last admin action</Th><Th>Notes</Th></tr></thead>
          <tbody>{data.staff.map((s: any) => (
            <tr key={s.id}><Td>{s.email}</Td><Td>{s.role}</Td><Td><Badge tone={s.mfa ? 'green' : 'red'}>{s.mfa ? 'Enrolled' : 'Missing'}</Badge></Td>
              <Td>{fmtDate(s.lastSignInAt)}</Td><Td>{s.sessions}</Td><Td>{fmtDate(s.lastAdminAction)}</Td><Td>{s.issues.join('. ') || 'None'}</Td></tr>))}</tbody></Table>

        <h3 className="font-bold mt-5 mb-2">Unusual admin activity, last 24 hours</h3>
        {data.findings.length === 0 ? <p className="text-sm text-green-700">Nothing unusual.</p> :
          <Table><thead><tr><Th>Who</Th><Th>What</Th><Th>Detail</Th></tr></thead>
            <tbody>{data.findings.map((f: any, i: number) => <tr key={i}><Td>{f.who}</Td><Td><Badge tone={f.severity === 'high' ? 'red' : 'amber'}>{f.title}</Badge></Td><Td>{f.detail}</Td></tr>)}</tbody></Table>}
        <p className="text-xs text-brand-muted mt-2">These are prompts to check, not proof of anything. A busy day can look the same. High items also open an alert and email you.</p>

        <h3 className="font-bold mt-5 mb-2">Security checks</h3>
        <Table><thead><tr><Th>Check</Th><Th>Result</Th><Th>Detail</Th></tr></thead>
          <tbody>{data.checks.map((c: any) => <tr key={c.key}><Td>{c.name}</Td><Td><Badge tone={TONE[c.status as keyof typeof TONE]}>{LABEL[c.status as keyof typeof LABEL]}</Badge></Td><Td>{c.detail}</Td></tr>)}</tbody></Table>

        <h3 className="font-bold mt-5 mb-2">Sensitive actions, last 7 days</h3>
        {data.sensitive.length === 0 ? <p className="text-sm text-brand-muted">None.</p> :
          <Table><thead><tr><Th>When</Th><Th>Who</Th><Th>Action</Th><Th>Target</Th><Th>IP</Th></tr></thead>
            <tbody>{data.sensitive.map((r: any, i: number) => <tr key={i}><Td>{fmtDate(r.at)}</Td><Td>{r.who}</Td><Td><code>{r.action}</code></Td><Td className="font-mono text-xs">{r.target || ''}</Td><Td>{r.ip || ''}</Td></tr>)}</tbody></Table>}
        <p className="text-xs text-brand-muted mt-4">{data.notMeasured}</p>
      </>)}
    </div>
  );
}
