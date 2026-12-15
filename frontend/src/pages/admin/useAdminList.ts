import { useCallback, useEffect, useRef, useState } from 'react';
import { adminCall } from './adminApi';

/** Loads one paginated admin list, with loading and error state and a stale response guard. */
export function useAdminList<T = any>(op: string, params: Record<string, unknown>) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const seq = useRef(0);
  const key = JSON.stringify(params);
  const load = useCallback(async () => {
    const mine = ++seq.current;
    setLoading(true); setError('');
    try { const d = await adminCall<T>(op, JSON.parse(key)); if (mine === seq.current) setData(d); }
    catch (e: any) { if (mine === seq.current) setError(e.message || 'Something went wrong'); }
    if (mine === seq.current) setLoading(false);
  }, [op, key]);
  useEffect(() => { load(); }, [load]);
  return { data, loading, error, reload: load };
}
