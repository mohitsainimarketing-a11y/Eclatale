import React from 'react';

/** Small dependency free bar chart. One series, labelled axis ends, readable by screen readers. */
export function BarChart({ data, label, color = '#7c5cfc', height = 90 }: { data: { day: string; value: number }[]; label: string; color?: string; height?: number }) {
  const max = Math.max(1, ...data.map(d => d.value));
  const w = 100 / Math.max(1, data.length);
  const total = data.reduce((a, d) => a + d.value, 0);
  return (
    <figure className="card p-3">
      <figcaption className="flex items-baseline justify-between mb-1"><span className="text-xs font-semibold text-brand-muted uppercase">{label}</span><span className="text-sm font-extrabold">{total}</span></figcaption>
      <svg viewBox={`0 0 100 ${height}`} preserveAspectRatio="none" className="w-full" style={{ height }} role="img" aria-label={`${label}: ${total} in total over ${data.length} days`}>
        {data.map((d, i) => { const h = (d.value / max) * (height - 4); return <rect key={d.day} x={i * w + w * 0.12} width={w * 0.76} y={height - h} height={h} fill={color} rx="0.6"><title>{`${d.day}: ${d.value}`}</title></rect>; })}
      </svg>
      <div className="flex justify-between text-[10px] text-brand-muted mt-1"><span>{data[0]?.day.slice(5)}</span><span>{data[data.length - 1]?.day.slice(5)}</span></div>
    </figure>
  );
}
