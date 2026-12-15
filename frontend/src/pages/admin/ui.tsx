import React from 'react';

export function State({ loading, error, empty, onRetry }: { loading: boolean; error: string; empty: boolean; onRetry: () => void }) {
  if (loading) return <p className="text-sm text-brand-muted py-6" role="status">Loading...</p>;
  if (error) return <div className="py-4"><p className="text-sm text-red-600 mb-2" role="alert">{error}</p><button className="btn-primary !py-1.5 !px-4 text-sm" onClick={onRetry}>Try again</button></div>;
  if (empty) return <p className="text-sm text-brand-muted py-6">Nothing to show yet.</p>;
  return null;
}

export function Pager({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div className="flex items-center justify-between mt-3 text-sm text-brand-muted">
      <span>{total} total</span>
      <div className="flex items-center gap-2">
        <button className="px-3 py-1 border rounded disabled:opacity-40" disabled={page <= 0} onClick={() => onPage(page - 1)}>Previous</button>
        <span>Page {page + 1} of {pages}</span>
        <button className="px-3 py-1 border rounded disabled:opacity-40" disabled={page + 1 >= pages} onClick={() => onPage(page + 1)}>Next</button>
      </div>
    </div>
  );
}

export function Badge({ tone, children }: { tone: 'green' | 'amber' | 'red' | 'gray'; children: React.ReactNode }) {
  const c = { green: 'bg-green-100 text-green-800', amber: 'bg-amber-100 text-amber-800', red: 'bg-red-100 text-red-800', gray: 'bg-gray-100 text-gray-700' }[tone];
  return <span className={`inline-block text-xs font-semibold px-2 py-0.5 rounded-full ${c}`}>{children}</span>;
}

export const Table = ({ children }: { children: React.ReactNode }) => (
  <div className="card p-0 overflow-x-auto"><table className="w-full text-sm">{children}</table></div>
);
export const Th = ({ children }: { children?: React.ReactNode }) => <th className="text-left px-3 py-2 font-semibold text-brand-muted whitespace-nowrap">{children}</th>;
export const Td = ({ children, className = '' }: { children?: React.ReactNode; className?: string }) => <td className={`px-3 py-2 border-t border-gray-100 ${className}`}>{children}</td>;
