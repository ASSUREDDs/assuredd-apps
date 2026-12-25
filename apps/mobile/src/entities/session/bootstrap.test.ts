import { beforeEach, describe, expect, it } from 'vitest';

import { clearTokens, getTokens, startSession } from '@/shared/api/token-storage';
import { setPhone } from '@/shared/testing/expo-secure-store';
import { answerWith, mockFetch, offline } from '@/shared/testing/network';

import { bootstrapSession } from './bootstrap';
import { getSessionUserId, useSessionStore } from './session.store';
import { rejectSession, TOKENS, USER } from './testing/session';
import { clearCachedUser, saveCachedUser } from './user-cache';

const SIGNED_IN = { user: USER, status: 'authenticated', isExpired: false };

function restart() {
    useSessionStore.setState({ user: null, status: 'idle', isExpired: false });
    return bootstrapSession();
}

beforeEach(async () => {
    await startSession(TOKENS);
    await saveCachedUser(USER);
});

describe('start of the app', () => {
    it('keeps the courier signed in without a connection after an earlier start with it', async () => {
        await clearCachedUser();
        mockFetch(answerWith(200, USER));
        await restart();
        mockFetch(offline);
        await restart();

        expect(useSessionStore.getState()).toMatchObject(SIGNED_IN);
        expect(await getTokens()).toEqual(TOKENS);
    });

    it.each([
        ['400', answerWith(400, { code: 'VALIDATION_FAILED', message: 'Changed' })],
        ['403 of a proxy', answerWith(403, '<html>')],
        ['404', answerWith(404, { code: 'NOT_FOUND', message: 'Moved' })],
        ['a changed profile format', answerWith(200, { id: USER.id })],
        ['503', answerWith(503, '<html>')],
    ])('keeps the courier signed in after an unexpected answer: %s', async (_, answer) => {
        mockFetch(answer);
        await restart();

        expect(useSessionStore.getState()).toMatchObject(SIGNED_IN);
        expect(await getTokens()).toEqual(TOKENS);
    });

    it('keeps the courier signed in when the app starts in the background before the first unlock', async () => {
        setPhone('restarted');
        await restart();

        expect(useSessionStore.getState()).toMatchObject(SIGNED_IN);
    });

    it('keeps the tokens when there is no saved profile', async () => {
        await clearCachedUser();
        mockFetch(offline);
        await restart();

        expect(useSessionStore.getState()).toMatchObject({ status: 'unauthenticated', isExpired: false });
        expect(await getTokens()).toEqual(TOKENS);
    });

    it('signs out and tells why when the server rejects the session', async () => {
        mockFetch(rejectSession);
        await restart();

        expect(useSessionStore.getState()).toMatchObject({ user: null, status: 'unauthenticated', isExpired: true });
        expect(await getTokens()).toBeNull();
    });

    it('sends nothing without tokens', async () => {
        await clearTokens();
        const fetch = mockFetch(answerWith(200, USER));
        await restart();

        expect(useSessionStore.getState()).toMatchObject({ status: 'unauthenticated', isExpired: false });
        expect(fetch).not.toHaveBeenCalled();
    });
});

describe('user of the session', () => {
    it('is read from the saved profile when the app runs in the background', async () => {
        useSessionStore.setState({ user: null, status: 'idle' });
        expect(await getSessionUserId()).toBe(USER.id);
    });

    it('is nobody after signing out', async () => {
        useSessionStore.setState({ user: null, status: 'unauthenticated' });
        expect(await getSessionUserId()).toBeNull();
    });
});
