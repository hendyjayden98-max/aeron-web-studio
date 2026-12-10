import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/index.css';
import App from '../../src/App.jsx';

document.body.dataset.testMode = 'synthetic-only';
globalThis.fetch = async (input) => {
  const url = new URL(input, window.location.origin);
  if (url.pathname === '/api/billing-history') {
    return {
      ok: true,
      status: 200,
      json: async () => ({ records: [], limited: false }),
    };
  }
  throw new Error(`Blocked unmocked test request: ${url.pathname}`);
};

createRoot(document.getElementById('root')).render(<App />);
