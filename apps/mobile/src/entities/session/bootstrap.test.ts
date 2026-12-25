import type { User } from '@app/contracts';
import { beforeEach, describe, expect, it } from 'vitest';

import { clearTokens, getTokens, setTokens } from '@/shared/api/token-storage';
import { answerWith, mockFetch, offline } from '@/shared/testing/network';

import { bootstrapSession } from './bootstrap';
import { useSessionStore } from './session.store';
import { clearCachedUser, saveCachedUser } from './user-cache';

const TOKENS = { accessToken: 'access', refreshToken: 'refresh' };

const USER: User = {
    id: '3f0f6a53-9a2e-4c0b-8f43-0d0d4a1f2b11',
    email: 'courier@example.com',
    firstName: 'Test',
    lastName: 'Courier',
    phone: { countryCode: '+380', number: '501234567' },
    gender: 'other',
    address: { city: 'Lviv', street: 'Test', houseNumber: '1', latitude: 49.84, longitude: 24.03 },
};

beforeEach(async () => {
    await setTokens(TOKENS);
    await saveCachedUser(USER);
    useSessionStore.setState({ user: null, status: 'idle' });
});

describe('start of the app', () => {
    it('keeps the courier signed in without a connection after an earlier start with it', async () => {
        await clearCachedUser();
        mockFetch(answerWith(200, USER));
        await bootstrapSession();
        useSessionStore.setState({ user: null, status: 'idle' });
        mockFetch(offline);
        await bootstrapSession();

        expect(useSessionStore.getState()).toMatchObject({ user: USER, status: 'authenticated' });
        expect(await getTokens()).toEqual(TOKENS);
    });

    it('keeps the tokens without a connection and without a saved profile', async () => {
        await clearCachedUser();
        mockFetch(offline);
        await bootstrapSession();

        expect(useSessionStore.getState().status).toBe('unauthenticated');
        expect(await getTokens()).toEqual(TOKENS);
    });

    it('signs out when the server rejects the session', async () => {
        mockFetch(answerWith(401, { code: 'UNAUTHORIZED', message: 'Expired' }));
        await bootstrapSession();

        expect(useSessionStore.getState()).toMatchObject({ user: null, status: 'unauthenticated' });
        expect(await getTokens()).toBeNull();
    });

    it('sends nothing without tokens', async () => {
        await clearTokens();
        const fetch = mockFetch(answerWith(200, USER));
        await bootstrapSession();

        expect(useSessionStore.getState().status).toBe('unauthenticated');
        expect(fetch).not.toHaveBeenCalled();
    });
});
