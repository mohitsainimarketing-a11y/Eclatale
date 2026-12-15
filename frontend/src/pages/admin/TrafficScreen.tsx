import React, { useState } from 'react';
import { useAdminList } from './useAdminList';
import { BarChart } from './charts';
import { State, Table, Td, Th } from './ui';

export default function TrafficScreen() {
  const [days, setDays] = useState(30);
  const { data, loading, error, reload } = useAdminList<any>('traffic', { days });
  return (
    <div>
      <div className="flex items-center gap-2 mb-3">
        {[7, 30, 90].map(d => <button key={d} onClick={() => setDays(d)} aria-pressed={days === d} className={`px-3 py-1.5 rounded-lg text-sm border ${days === d ? 'bg-purple-50 font-bold' : ''}`}>{d} days</button>)}
      </div>
      <State loading={loading && !data} error={error} empty={!!data && data.pageViews === 0} onRetry={reload} />
      {data && data.pageViews === 0 && <p className="text-sm text-brand-muted">Counting starts once the tracker is live. It respects Do Not Track, stores no cookie and no IP address.</p>}
      {data && data.pageViews > 0 && (<>
        <div className="grid sm:grid-cols-2 gap-3 mb-4">
          <BarChart label="Page views" data={data.daily.map((d: any) => ({ day: d.day, value: d.views }))} />
          <BarChart label="Visitors per day, added up" color="#14b8a6" data={data.daily.map((d: any) => ({ day: d.day, value: d.visitors }))} />
        </div>
        <p className="text-xs text-brand-muted mb-4">Visitors are counted per day because we do not follow anyone from one day to the next. Someone who visits on three days counts three times.</p>
        <div className="grid lg:grid-cols-2 gap-4">
          <div><h3 className="font-bold mb-2">Top pages</h3><Table><thead><tr><Th>Page</Th><Th>Views</Th><Th>Visitors</Th></tr></thead><tbody>{data.topPages.map((p: any) => <tr key={p.path}><Td>{p.path}</Td><Td>{p.views}</Td><Td>{p.visitors}</Td></tr>)}</tbody></Table></div>
          <div><h3 className="font-bold mb-2">Where people came from</h3>{data.referrers.length === 0 ? <p className="text-sm text-brand-muted">No outside referrers yet. Direct visits and private browsers show nothing here.</p> : <Table><thead><tr><Th>Site</Th><Th>Views</Th></tr></thead><tbody>{data.referrers.map((r: any) => <tr key={r.host}><Td>{r.host}</Td><Td>{r.views}</Td></tr>)}</tbody></Table>}</div>
          <div><h3 className="font-bold mb-2">Campaigns (UTM)</h3>{data.campaigns.length === 0 ? <p className="text-sm text-brand-muted">No tagged links yet. Add utm_source, utm_medium and utm_campaign to links you share.</p> : <Table><thead><tr><Th>Source</Th><Th>Medium</Th><Th>Campaign</Th><Th>Views</Th></tr></thead><tbody>{data.campaigns.map((c: any, i: number) => <tr key={i}><Td>{c.source}</Td><Td>{c.medium}</Td><Td>{c.campaign}</Td><Td>{c.views}</Td></tr>)}</tbody></Table>}</div>
          <div><h3 className="font-bold mb-2">Devices</h3><Table><thead><tr><Th>Device</Th><Th>Views</Th></tr></thead><tbody>{data.devices.map((d: any) => <tr key={d.device}><Td>{d.device}</Td><Td>{d.views}</Td></tr>)}</tbody></Table></div>
        </div>
      </>)}
    </div>
  );
}
