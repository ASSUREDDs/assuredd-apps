import { beforeEach, describe, expect, it } from 'vitest';

import { createAuth, PAUSE_MS, REPEAT_MS, TOKEN_TTL_MS } from './testing/auth';

const INVALID = 'INVALID_REFRESH_TOKEN';
const IN_PROGRESS = 'REFRESH_IN_PROGRESS';
const ISSUED = /^token-\d+\.secret-\d+$/;

let auth: ReturnType<typeof createAuth>;
let first: string;

beforeEach(async () => {
    auth = createAuth();
    first = await auth.signIn();
});

describe('refresh repeated after a lost answer', () => {
    it('gives a working token', async () => {
        await auth.refresh(first);
        auth.wait(REPEAT_MS);
        const repeated = await auth.refresh(first);

        expect(repeated).toMatch(ISSUED);
        expect(await auth.refresh(repeated)).toMatch(ISSUED);
    });

    it('works again when the second answer is lost too, but the period does not start over', async () => {
        await auth.refresh(first);
        auth.wait(REPEAT_MS / 2);
        expect(await auth.refresh(first)).toMatch(ISSUED);
        auth.wait(REPEAT_MS / 2);
        expect(await auth.refresh(first)).toMatch(ISSUED);
        auth.wait(1);
        expect(await auth.refresh(first)).toBe(INVALID);
    });

    it('does not touch the new token when the first request arrives after the repeated one', async () => {
        const received = await auth.refresh(first);
        auth.wait(PAUSE_MS - 1);

        expect(await auth.refresh(first)).toBe(IN_PROGRESS);
        expect(await auth.refresh(received)).toMatch(ISSUED);
    });

    it('waits again after each new token', async () => {
        await auth.refresh(first);
        auth.wait(PAUSE_MS);
        const received = await auth.refresh(first);
        auth.wait(PAUSE_MS - 1);

        expect(await auth.refresh(first)).toBe(IN_PROGRESS);
        expect(await auth.refresh(received)).toMatch(ISSUED);
    });

    it('closes the token from the lost answer after the pause, and its use ends all sessions', async () => {
        const lost = await auth.refresh(first);
        auth.wait(PAUSE_MS);
        const repeated = await auth.refresh(first);

        expect(await auth.refresh(lost)).toBe(INVALID);
        expect(await auth.refresh(repeated)).toBe(INVALID);
    });

    it('asks to retry later when another refresh was faster', async () => {
        const results = await Promise.all([auth.refresh(first), auth.refresh(first)]);

        expect(results).toEqual([expect.stringMatching(ISSUED), IN_PROGRESS]);
        expect(await auth.refresh(results[0])).toMatch(ISSUED);
    });
});

describe('reuse of an old token', () => {
    it.each([
        ['after the period', async () => auth.wait(REPEAT_MS + 1)],
        ['when the new token is already used', async (next: string) => void (await auth.refresh(next))],
    ])('ends all sessions of the courier %s', async (_, prepare) => {
        const otherDevice = await auth.signIn();
        const next = await auth.refresh(first);
        await prepare(next);

        expect(await auth.refresh(first)).toBe(INVALID);
        expect(await auth.refresh(otherDevice)).toBe(INVALID);
        expect([...auth.refreshTokens.saved.values()].filter(({ revokedAt }) => !revokedAt)).toEqual([]);
    });

    it('is refused after all sessions were ended, also within the period', async () => {
        const otherDevice = await auth.signIn();
        await auth.refresh(otherDevice);
        const next = await auth.refresh(first);
        await auth.refresh(next);
        await auth.refresh(first);

        expect(await auth.refresh(otherDevice)).toBe(INVALID);
    });
});

describe('sign-out', () => {
    it('closes the token', async () => {
        await auth.signOut(first);
        expect(await auth.refresh(first)).toBe(INVALID);
    });

    it('closes the old and the new token when the phone still has the old one', async () => {
        const next = await auth.refresh(first);
        await auth.signOut(first);

        expect(await auth.refresh(first)).toBe(INVALID);
        expect(await auth.refresh(next)).toBe(INVALID);
    });
});

describe('refused tokens', () => {
    it('does not close the session at sign-out when the secret is wrong', async () => {
        await auth.signOut('token-1.guess');
        expect(await auth.refresh(first)).toMatch(ISSUED);
    });

    it('does not end the sessions when the secret is wrong', async () => {
        const next = await auth.refresh(first);

        expect(await auth.refresh('token-1.guess')).toBe(INVALID);
        expect(await auth.refresh(next)).toMatch(ISSUED);
    });

    it('refuses an expired token', async () => {
        auth.wait(TOKEN_TTL_MS + 1);
        expect(await auth.refresh(first)).toBe(INVALID);
    });

    it('refuses an unknown token', async () => {
        expect(await auth.refresh('token-9.secret-9')).toBe(INVALID);
    });
});
