import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    lib: {
      entry: 'src/index.ts',
      name: 'ChatHoundWidget',
      formats: ['iife'],
      fileName: () => 'widget.js',
    },
  },
});
