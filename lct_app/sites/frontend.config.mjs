import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react-swc';
import tailwindcss from '@tailwindcss/vite';
import { BUILD_INFO } from './buildInfo.js';

// Anyone can check which commit a page came from: <meta name="lct-build" content="<sha> <channel>">.
const buildMeta = {
  name: 'lct-build-meta',
  transformIndexHtml: () => [{ tag: 'meta', attrs: { name: 'lct-build', content: `${BUILD_INFO.sha} ${BUILD_INFO.channel}` }, injectTo: 'head' }],
};

export default defineConfig({
  // Never embed owner environment values or copy unrelated public artifacts.
  envDir: false,
  envPrefix: [],
  define: { 'import.meta.env.VITE_SITES_MODE': JSON.stringify('true') },
  publicDir: false,
  // Search explicitly uses CPU/WASM; avoid bundling unused GPU runtimes.
  resolve: { alias: [{ find: /^onnxruntime-web\/webgpu$/, replacement: 'onnxruntime-web/wasm' }] },
  plugins: [react(), tailwindcss(), buildMeta],
  esbuild: {
    drop: ['debugger'],
    pure: ['console.log', 'console.info', 'console.debug'],
  },
  build: { outDir: 'dist/client', target: 'es2022' },
});
