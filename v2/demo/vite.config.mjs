import { defineConfig, loadEnv } from 'vite';
import { fileURLToPath } from 'node:url';
import { isPublicMapboxToken } from './site-token.mjs';
import { regionalRoofPacks } from './regional/roof-pack-builder.mjs';

const projectRoot = fileURLToPath(new URL('../../', import.meta.url));

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, projectRoot, 'VITE_MAPBOX_API_KEY');
  const token = (env.VITE_MAPBOX_API_KEY || '').trim();
  if (token && !isPublicMapboxToken(token)) throw new Error('Only public Mapbox tokens may enter the preview build');

  return {
    root: fileURLToPath(new URL('./', import.meta.url)),
    base: process.env.VERCEL ? '/v2/' : '/Zerana/v2/',
    publicDir: false,
    // Preserve the isolated environment prefix and expose the two explicit inputs.
    envPrefix: 'ZERANA_DEMO_',
    define: {
      'import.meta.env.VITE_MAPBOX_API_KEY': JSON.stringify(token),
      'import.meta.env.VITE_BUILD_SHA': JSON.stringify(process.env.VITE_BUILD_SHA || 'local'),
    },
    server: { host: '127.0.0.1', port: 5174, strictPort: true },
    plugins: [regionalRoofPacks()],
    worker: { format: 'es', plugins: () => [regionalRoofPacks()] },
    build: {
      rollupOptions: { input: {
        game:fileURLToPath(new URL('./index.html',import.meta.url)),
        survey:fileURLToPath(new URL('./survey.html',import.meta.url)),
      } },
      outDir: fileURLToPath(new URL('../demo-dist/', import.meta.url)),
      emptyOutDir: true,
      sourcemap: true,
    },
  };
});
