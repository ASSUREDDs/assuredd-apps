import js from '@eslint/js';
import simpleImportSort from 'eslint-plugin-simple-import-sort';
import tseslint from 'typescript-eslint';

const platformMessage = 'sdk-core is platform-free. Put platform code behind an adapter in sdk-react-native.';
const hostStackMessage = 'sdk-core does not depend on the host app stack.';

export default tseslint.config(
    { ignores: ['dist/**', 'eslint.config.mjs'] },
    js.configs.recommended,
    ...tseslint.configs.recommended,
    {
        files: ['src/**/*.ts'],
        plugins: { 'simple-import-sort': simpleImportSort },
        rules: {
            'no-restricted-imports': [
                'error',
                {
                    patterns: [
                        { group: ['react', 'react/*', 'react-dom', 'react-dom/*'], message: platformMessage },
                        { group: ['react-native', 'react-native/*', 'react-native-*', '@react-native/*', '@react-native-*/*'], message: platformMessage },
                        { group: ['expo', 'expo/*', 'expo-*', '@expo/*'], message: platformMessage },
                        { group: ['@rnmapbox/*', 'mapbox-gl', '@maplibre/*', 'maplibre-gl'], message: platformMessage },
                        { group: ['node:*'], message: platformMessage },
                        { group: ['@tanstack/*', 'zustand', 'zustand/*', 'i18next', 'react-i18next'], message: hostStackMessage },
                    ],
                },
            ],
            'no-restricted-globals': [
                'error',
                { name: 'window', message: platformMessage },
                { name: 'document', message: platformMessage },
                { name: 'navigator', message: platformMessage },
                { name: 'localStorage', message: platformMessage },
                { name: 'sessionStorage', message: platformMessage },
            ],
            'simple-import-sort/imports': 'error',
            'simple-import-sort/exports': 'error',
        },
    },
);
