import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vitest/config';
import react from '@vitejs/plugin-react';

function powerCurationDevPlugin(): Plugin {
  return {
    name: 'power-curation-dev',
    configureServer(server) {
      server.middlewares.use('/__dev/power-curation', (req, res) => {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ ok: false, error: 'Method not allowed' }));
          return;
        }
        let raw = '';
        req.on('data', (chunk: Buffer) => {
          raw += chunk.toString('utf-8');
          if (raw.length > 16_384) req.destroy();
        });
        req.on('end', () => {
          try {
            const body = JSON.parse(raw || '{}') as { id?: unknown; action?: unknown };
            const id = typeof body.id === 'string' ? body.id.trim() : '';
            const action = body.action === 'approve' || body.action === 'reject' ? body.action : null;
            if (!id || id.length > 200 || !action) {
              res.statusCode = 400;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ ok: false, error: 'Invalid id or action' }));
              return;
            }
            execFile(
              'uv',
              ['run', 'python', '-I', 'ml/power_grid/curate_detection.py', '--id', id, '--action', action],
              { cwd: __dirname, timeout: 15_000 },
              (err, stdout, stderr) => {
                res.setHeader('Content-Type', 'application/json');
                if (err) {
                  res.statusCode = 500;
                  res.end(JSON.stringify({ ok: false, error: stderr || err.message }));
                  return;
                }
                const lines = stdout.trim().split('\n');
                const last = lines[lines.length - 1] ?? '{}';
                let parsed: unknown = last;
                try {
                  parsed = JSON.parse(last);
                } catch {
                  // keep raw line
                }
                res.statusCode = 200;
                res.end(JSON.stringify({ ok: true, result: parsed }));
              }
            );
          } catch (e) {
            res.statusCode = 400;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ ok: false, error: String(e) }));
          }
        });
      });
    },
  };
}

function inputSwitchPolyfillCssPlugin(): Plugin {
  return {
    name: 'input-switch-polyfill-css',
    generateBundle() {
      const cssPath = path.resolve(
        __dirname,
        'node_modules/input-switch-polyfill/input-switch-polyfill.css'
      );
      if (fs.existsSync(cssPath)) {
        this.emitFile({
          type: 'asset',
          fileName: 'assets/input-switch-polyfill.css',
          source: fs.readFileSync(cssPath, 'utf-8'),
        });
      }
    },
  };
}

export default defineConfig({
  // GitHub Pages serves from /<repo>/; the deploy workflow sets VITE_BASE.
  base: process.env.VITE_BASE ?? '/',
  plugins: [react(), inputSwitchPolyfillCssPlugin(), powerCurationDevPlugin()],
  optimizeDeps: {
    exclude: ['input-switch-polyfill'],
  },
  build: {
    target: 'esnext',
  },
  test: {
    environment: 'jsdom',
    globals: true,
    include: ['src/__tests__/**/*.test.{ts,tsx}'],
  },
});
