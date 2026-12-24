import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  const studentOnly = mode === 'student';
  return {
    base: studentOnly ? '/student-app/' : '/',
    plugins: [react()],
    server: {
      host: '0.0.0.0',
      port: 5173,
      proxy: {
        '/api': {
          target: 'https://localhost:3000',
          changeOrigin: true,
          secure: false,          // accept the self-signed LAN cert
        },
        '/socket.io': {
          target: 'https://localhost:3000',
          changeOrigin: true,
          secure: false,
          ws: true,
        },
      },
    },
    build: {
      outDir: studentOnly ? 'dist-student' : 'dist',
      chunkSizeWarningLimit: 350,
      rollupOptions: {
        output: {
          manualChunks: { vendor: ['react', 'react-dom', 'react-router-dom', 'axios'] },
        },
      },
    },
  };
});