import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const projectRoot = fileURLToPath(new URL('../..', import.meta.url));

export default defineConfig({
  root: projectRoot,
  plugins: [react()],
  resolve: {
    alias: [
      {
        find: './auth/AuthContext.js',
        replacement: resolve(projectRoot, 'tests/browser/fixtures/auth-context.js'),
      },
      {
        find: './data/useCustomerData.js',
        replacement: resolve(projectRoot, 'tests/browser/fixtures/customer-data.js'),
      },
      {
        find: './components/PayChaseAssistant.jsx',
        replacement: resolve(projectRoot, 'tests/browser/fixtures/PayChaseAssistant.jsx'),
      },
    ],
  },
  server: {
    host: '127.0.0.1',
    port: 4174,
    strictPort: true,
  },
});
