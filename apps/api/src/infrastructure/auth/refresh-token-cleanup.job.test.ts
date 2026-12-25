import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Logger } from '@nestjs/common';

import { createAuth, TOKEN_TTL_MS } from '@application/auth/testing/auth';
import { HOUR_MS } from '@infrastructure/shared/time';

import { RefreshTokenCleanupJob } from './refresh-token-cleanup.job';

let auth: ReturnType<typeof createAuth>;
let job: RefreshTokenCleanupJob;

const savedIds = () => [...auth.refreshTokens.saved.keys()];

beforeEach(() => {
    vi.useFakeTimers();
    Logger.overrideLogger(false);
    auth = createAuth();
    job = new RefreshTokenCleanupJob(auth.refreshTokens, auth.clock);
});

afterEach(() => {
    job.onModuleDestroy();
    vi.useRealTimers();
});

it('deletes only expired tokens, every hour', async () => {
    await auth.signIn();
    auth.wait(TOKEN_TTL_MS + 1);
    await auth.signIn();
    job.onModuleInit();
    await vi.advanceTimersByTimeAsync(0);
    expect(savedIds()).toEqual(['token-2']);

    auth.wait(TOKEN_TTL_MS + 1);
    await vi.advanceTimersByTimeAsync(HOUR_MS - 1);
    expect(savedIds()).toEqual(['token-2']);
    await vi.advanceTimersByTimeAsync(1);
    expect(savedIds()).toEqual([]);
});

it('keeps revoked tokens until they expire, so that a stolen one is still noticed', async () => {
    const old = await auth.signIn();
    const current = await auth.refresh(await auth.refresh(old));
    auth.wait(TOKEN_TTL_MS);
    job.onModuleInit();
    await vi.advanceTimersByTimeAsync(0);

    expect(savedIds()).toHaveLength(3);
    await auth.refresh(old);
    expect(await auth.refresh(current)).toBe('INVALID_REFRESH_TOKEN');
});
