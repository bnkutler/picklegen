import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

// See web/src/lib/empty-module.js -- these are jsPDF's optional doc.html()
// dependencies, which nothing in this app reaches.
const stub = fileURLToPath(new URL('./web/src/lib/empty-module.js', import.meta.url));

export default defineConfig({
  plugins: [react()],
  root: 'web',
  resolve: {
    alias: { html2canvas: stub, dompurify: stub, canvg: stub },
  },
  build: {
    outDir: '../dist',
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:3000',
    },
  },
});
