import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Faculty Portal is a separate app from the download website and the
// lab Teacher app. Default dev port 5174 so it can run beside them.
export default defineConfig({
  plugins: [react()],
  server: { port: 5174 },
  preview: { port: 4174 },
});
