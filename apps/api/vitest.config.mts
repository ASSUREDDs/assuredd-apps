import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const fromSrc = (folder: string) => fileURLToPath(new URL(`./src/${folder}/`, import.meta.url));

export default defineConfig({
    resolve: {
        alias: [
            { find: /^@domain\//, replacement: fromSrc('domain') },
            { find: /^@application\//, replacement: fromSrc('application') },
            { find: /^@infrastructure\//, replacement: fromSrc('infrastructure') },
        ],
    },
    test: {
        include: ['src/**/*.test.ts'],
        setupFiles: ['reflect-metadata'],
    },
});
