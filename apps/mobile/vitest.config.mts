import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const fromRoot = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
    oxc: { jsx: { runtime: 'automatic' } },
    resolve: {
        alias: [
            { find: /^react-native$/, replacement: fromRoot('./src/shared/testing/react-native.ts') },
            { find: /^expo-secure-store$/, replacement: fromRoot('./src/shared/testing/expo-secure-store.ts') },
            { find: /^expo-location$/, replacement: fromRoot('./src/shared/testing/expo-location.ts') },
            { find: /^expo-constants$/, replacement: fromRoot('./src/shared/testing/expo-constants.ts') },
            { find: /^expo-file-system$/, replacement: fromRoot('./src/shared/testing/expo-file-system.ts') },
            { find: /^@\//, replacement: fromRoot('./src/') },
        ],
    },
    test: {
        include: ['src/**/*.test.{ts,tsx}'],
        setupFiles: ['src/shared/testing/setup.ts'],
    },
});
