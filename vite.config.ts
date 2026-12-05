import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { defineConfig } from 'vite';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets and firebase-applet-config.json into dist/ so root-relative
      // URLs resolve seamlessly in both dev and production builds.
      {
        name: 'copy-unbundled-assets-and-config',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, { recursive: true, force: true });
          }
          const fbConfigSrc = path.resolve(__dirname, 'firebase-applet-config.json');
          const fbConfigDist = path.resolve(distDir, 'firebase-applet-config.json');
          if (fs.existsSync(distDir) && fs.existsSync(fbConfigSrc)) {
            fs.copyFileSync(fbConfigSrc, fbConfigDist);
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    build: {
      target: 'esnext',
      rollupOptions: {
        input: {
          main: path.resolve(__dirname, 'index.html'),
          donor: path.resolve(__dirname, 'donor.html'),
          ngo: path.resolve(__dirname, 'ngo.html'),
          admin: path.resolve(__dirname, 'admin.html'),
        },
        external: [
          /^https:\/\/www\.gstatic\.com\/firebasejs\/.*/,
          /^https:\/\/cdn\.jsdelivr\.net\/npm\/@supabase\/.*/,
        ],
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
