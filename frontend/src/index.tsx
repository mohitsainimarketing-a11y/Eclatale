import React from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';
import App, { preloadRoute } from './App';

const rootElement = document.getElementById('root') as HTMLElement;

// If react-snap pre-rendered this page, use hydrateRoot to reuse the existing DOM.
// Load the current page's code first so hydration never suspends (see lib/lazyRoute.tsx).
if (rootElement.hasChildNodes()) {
  preloadRoute(window.location.pathname)
    .catch(() => {})
    .then(() => {
      ReactDOM.hydrateRoot(
        rootElement,
        <React.StrictMode><App /></React.StrictMode>
      );
    });
} else {
  ReactDOM.createRoot(rootElement).render(
    <React.StrictMode><App /></React.StrictMode>
  );
}

// Prerender only (react-snap's browser identifies itself as "ReactSnap").
// JSX such as {n} days left renders two neighbouring text nodes. A plain DOM
// snapshot serialises them as one string, which React 19 cannot hydrate (error
// #418, then the whole page is painted again). React's own server renderer puts
// an empty comment between such nodes, so do the same before the snapshot.
if (navigator.userAgent === 'ReactSnap') {
  const markTextBoundaries = () => {
    const walker = document.createTreeWalker(rootElement, NodeFilter.SHOW_TEXT);
    const pairs: Text[] = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.nextSibling && n.nextSibling.nodeType === Node.TEXT_NODE) pairs.push(n as Text);
    }
    pairs.forEach(t => t.after(document.createComment('')));
  };
  window.setInterval(markTextBoundaries, 100);
}
