import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Solo los tests de src/ (no las copias compiladas de dist/)
    include: ['src/**/*.spec.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      // Mide el código de la app, no los propios tests ni scripts
      include: ['src/**/*.ts'],
      exclude: ['src/tests/**', 'src/scripts/**', 'src/docs/**', 'src/index.ts'],
    },
  },
});