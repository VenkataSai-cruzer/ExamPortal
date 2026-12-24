import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

// Public pairing discovery: Teacher backend fetches this to exchange a
// 6-digit code without any env paste. Anon key is public by design.
const pairingConfig = {
  name: 'pairing-config',
  generateBundle() {
    // @ts-ignore emitFile provided by Rollup context
    this.emitFile({
      type: 'asset', fileName: 'pairing-config.json',
      source: JSON.stringify({
        supabaseUrl: (loadEnv('production', '.', 'VITE_').VITE_SUPABASE_URL || '').trim(),
        anonKey: (loadEnv('production', '.', 'VITE_').VITE_SUPABASE_ANON_KEY || '').trim(),
      }),
    });
  },
};
export default defineConfig({
  plugins: [react(), pairingConfig],
  server: { port: 5174 },
  preview: { port: 4174 },
});
