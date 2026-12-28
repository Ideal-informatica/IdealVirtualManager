import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';

/** Pacotes do workspace são TypeScript-fonte: precisam ser empacotados (não externalizados). */
const bundled = ['@ivm/core', '@ivm/shared', '@ivm/security', '@ivm/database', '@ivm/service', '@ivm/provider-mock', '@ivm/provider-esxi', '@ivm/ssh'];

export default defineConfig({
  main: {
    build: {
      externalizeDeps: { exclude: bundled },
      rollupOptions: {
        // Dependência nativa opcional do ssh2; não deve ser resolvida pelo bundler.
        external: ['cpu-features'],
        input: { index: resolve(__dirname, 'src/main/index.ts') },
      },
    },
  },
  preload: {
    build: {
      externalizeDeps: { exclude: bundled },
      rollupOptions: { input: { index: resolve(__dirname, 'src/preload/index.ts') } },
    },
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    plugins: [react()],
    build: { rollupOptions: { input: {
      index: resolve(__dirname, 'src/renderer/index.html'),
      'docker-files': resolve(__dirname, 'src/renderer/docker-files.html'),
      'console-window': resolve(__dirname, 'src/renderer/console-window.html'),
      'esxi-datastore': resolve(__dirname, 'src/renderer/esxi-datastore.html'),
    } } },
  },
});
