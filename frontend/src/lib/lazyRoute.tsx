import React, { Suspense, lazy } from 'react';

/**
 * React.lazy with a preload hook.
 *
 * Prerendered pages are hydrated, not rendered from scratch. If a page's code
 * is still downloading when React hydrates, React.lazy suspends, the saved HTML
 * cannot be matched (react-snap snapshots carry no Suspense markers) and React
 * throws error #418, discards the HTML and paints the page again. index.tsx
 * calls preload() for the current URL first, so by hydration time the
 * component is already loaded and renders synchronously.
 *
 * React 19 also needs Suspense markers in server HTML for any <Suspense> it
 * hydrates, so the Suspense boundary lives here and is only rendered while the
 * code is still loading (client-side navigation), never during hydration.
 */
export type PreloadableComponent<P> = React.ComponentType<P> & { preload: () => Promise<void> };

export function lazyRoute<P extends object>(
  factory: () => Promise<{ default: React.ComponentType<P> }>,
  fallback: React.ReactNode = null,
): PreloadableComponent<P> {
  let Loaded: React.ComponentType<P> | null = null;
  let pending: Promise<void> | null = null;
  const load = () => {
    if (!pending) pending = factory().then(m => { Loaded = m.default; });
    return pending;
  };
  const Lazy = lazy(() => load().then(() => ({ default: Loaded as React.ComponentType<P> })));
  const Route = (props: P) => (Loaded
    ? <Loaded {...props} />
    : <Suspense fallback={fallback}><Lazy {...props} /></Suspense>);
  return Object.assign(Route, { preload: load });
}
