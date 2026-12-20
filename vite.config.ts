import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  // Shown in the menu so a check can tell which commit is live.
  define: { __APP_COMMIT__: JSON.stringify((process.env.VERCEL_GIT_COMMIT_SHA || 'local').slice(0, 7)) },
  plugins: [react(), tailwindcss(), {
    name: 'novert-service-worker',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const template = readFileSync(new URL('./pwa/worker.js', import.meta.url), 'utf8');
      const icons = ['icon.svg', 'icon-192.png', 'icon-512.png', 'icon-maskable.png', 'apple-touch-icon.png'];
      const files = Object.keys(bundle).filter(name => name.startsWith('assets/') && !name.endsWith('.map'));
      const hash = createHash('sha256').update(template).update(JSON.stringify(files));
      for (const name of ['manifest.webmanifest', ...icons]) {
        hash.update(readFileSync(new URL('./public/' + name, import.meta.url)));
      }
      this.emitFile({
        type: 'asset',
        fileName: 'sw.js',
        source: template.replace('__VERSION__', hash.digest('hex').slice(0, 16))
          .replace('__PRECACHE__', JSON.stringify([...files, 'manifest.webmanifest', ...icons].map(name => './' + name))),
      });
    },
  }],
  server: { fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/firebase-applet-config.json'] } },
});
