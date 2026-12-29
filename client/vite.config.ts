import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_DIR = path.resolve(__dirname, '../engine');

function serveEnginePlugin(): Plugin {
  const mime: Record<string, string> = {
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
  };
  return {
    name: 'serve-engine-dir',
    configureServer(server) {
      server.middlewares.use('/engine', (req, res, next) => {
        const cleanUrl = (req.url || '/').split('?')[0];
        const safeRel = path.normalize(cleanUrl).replace(/^(\.\.[/\\])+/, '');
        const full = path.join(ENGINE_DIR, safeRel);
        if (!full.startsWith(ENGINE_DIR)) {
          res.statusCode = 403;
          res.end('Forbidden');
          return;
        }
        const ext = path.extname(full).toLowerCase();
        if (!mime[ext] || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
          next();
          return;
        }
        res.setHeader('Content-Type', mime[ext]);
        res.setHeader('Cache-Control', 'no-cache');
        fs.createReadStream(full).pipe(res);
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), serveEnginePlugin()],
  build: {
    outDir: 'dist',
    assetsDir: 'app-assets',
    sourcemap: false,
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:8099',
      '/assets': 'http://localhost:8099',
    },
  },
});
