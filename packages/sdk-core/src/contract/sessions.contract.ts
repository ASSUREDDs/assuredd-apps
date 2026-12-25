import { RefreshResponseSchema } from '@app/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Courier } from './api';
import { api } from './harness';

const IN_PROGRESS = 'REFRESH_IN_PROGRESS';
const ROUNDS = Array.from({ length: 10 }, (_, index) => index + 1);

let courier: Courier;

const post = (path: string, refreshToken: string, authorization?: string) =>
    api.call({ method: 'POST', path, authorization, body: { refreshToken } });

async function refresh(refreshToken: string): Promise<string> {
    const response = await post('/auth/refresh', refreshToken);
    const body = await response.json();
    return response.ok ? RefreshResponseSchema.parse(body).refreshToken : body.code;
}

const isWorking = async (refreshToken: string) => (await refresh(refreshToken)).includes('.');

async function refreshAfterPause(refreshToken: string): Promise<string> {
    return vi.waitUntil(
        async () => {
            const answer = await refresh(refreshToken);
            return answer !== IN_PROGRESS && answer;
        },
        { timeout: 60_000, interval: 500 },
    );
}

async function signOut({ auth }: Courier): Promise<void> {
    expect((await post('/auth/logout', auth.refreshToken, `Bearer ${auth.accessToken}`)).status).toBe(204);
}

beforeEach(async () => {
    courier = await api.registerCourier();
});

describe('refresh of the tokens', () => {
    it('can be repeated after a lost answer', { timeout: 90_000 }, async () => {
        const { refreshToken } = courier.auth;
        await refresh(refreshToken);

        expect(await isWorking(await refreshAfterPause(refreshToken))).toBe(true);
    });

    it('keeps the new token when the first request arrives after the repeated one', async () => {
        const { refreshToken } = courier.auth;
        const received = await refresh(refreshToken);

        expect(await refresh(refreshToken)).toBe(IN_PROGRESS);
        expect(await isWorking(received)).toBe(true);
    });

    it('ends all sessions when an old token is used after the new one', async () => {
        const { refreshToken } = courier.auth;
        const next = await refresh(refreshToken);
        const last = await refresh(next);

        expect(await isWorking(refreshToken)).toBe(false);
        expect(await isWorking(last)).toBe(false);
    });

    it('gives one working token to parallel requests', async () => {
        const { refreshToken } = courier.auth;
        const answers = await Promise.all(Array.from({ length: 8 }, () => refresh(refreshToken)));
        const issued = answers.filter((answer) => answer !== IN_PROGRESS);

        expect(issued).toHaveLength(1);
        expect(await isWorking(issued[0]!)).toBe(true);
    });
});

describe('sign-out', () => {
    it('closes the session when the phone sends the token from before the refresh', async () => {
        const { refreshToken } = courier.auth;
        const next = await refresh(refreshToken);
        await signOut(courier);

        expect(await isWorking(refreshToken)).toBe(false);
        expect(await isWorking(next)).toBe(false);
    });
});

describe('a refresh at the same moment', () => {
    it.each(ROUNDS)('does not survive sign-out, round %i', async () => {
        const [next] = await Promise.all([refresh(courier.auth.refreshToken), signOut(courier)]);

        expect(await isWorking(next)).toBe(false);
    });

    it.each(ROUNDS)('does not survive the end of all sessions, round %i', async () => {
        const { refreshToken } = courier.auth;
        const current = await refresh(await refresh(refreshToken));
        const [next] = await Promise.all([refresh(current), refresh(refreshToken)]);

        expect(await isWorking(next)).toBe(false);
    });
});
