import { defineConfig } from 'vite';

// base relativa: funciona igual en https://badattitles.github.io/hormiguero/ y en local.
export default defineConfig({
  base: './',
  worker: { format: 'es' },
  build: { target: 'es2022', sourcemap: true },
});
