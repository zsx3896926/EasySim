import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const API_PORT = process.env.EASYSIM_API_PORT || 8786;
const WEB_PORT = Number(process.env.EASYSIM_WEB_PORT || 5186);

export default defineConfig(({ mode }) => ({
  base: mode === 'showcase' ? './' : '/',
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: WEB_PORT,
    strictPort: false,
    proxy: {
      '/api': {
        target: `http://127.0.0.1:${API_PORT}`,
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: mode === 'showcase' ? 'dist-showcase' : 'dist',
    sourcemap: false,
    rollupOptions: {
      input: mode === 'showcase' ? 'showcase.html' : { app: 'index.html', showcase: 'showcase.html' },
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/react') || id.includes('node_modules/react-dom')) {
            return 'vendor-react';
          }
          if (id.includes('node_modules/@phosphor-icons')) {
            return 'vendor-icons';
          }
        },
      },
    },
  },
}));
