import { defineConfig } from 'vitest/config';

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

function readApiUrl(): string {
    const { ASSUREDD_API_URL = 'http://localhost:3551', CONTRACT_ALLOW_REMOTE } = process.env;
    const { hostname } = new URL(ASSUREDD_API_URL);
    if (!LOCAL_HOSTS.includes(hostname) && CONTRACT_ALLOW_REMOTE !== '1') {
        throw new Error(
            `Contract tests create couriers, obstacles and deliveries, so they run only against a local API, not ${hostname}. ` +
                'Set CONTRACT_ALLOW_REMOTE=1 if that server has no real data.',
        );
    }
    return ASSUREDD_API_URL.replace(/\/+$/, '');
}

export default defineConfig({
    test: {
        include: ['src/contract/**/*.contract.ts'],
        globalSetup: ['src/contract/setup.ts'],
        provide: {
            apiUrl: readApiUrl(),
            geocoderUrl: process.env.GEOCODER_URL ?? 'https://photon.komoot.io',
            needsRoutes: process.env.CONTRACT_ROUTES_REQUIRED === '1',
        },
        testTimeout: 30_000,
        hookTimeout: 30_000,
    },
});
