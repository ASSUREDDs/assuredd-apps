import { beforeEach, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { answerWith, captureError, mockFetch, offline } from '../testing/network';
import { authorizedRequest } from './authorized-request';
import { isNetworkError } from './errors';
import { onSessionRejected } from './refresh';
import { clearTokens, getTokens, startSession } from './token-storage';

const OLD_TOKENS = { accessToken: 'old', refreshToken: 'refresh-old' };
const NEW_TOKENS = { accessToken: 'new', refreshToken: 'refresh-new' };

const unauthorized = answerWith(401, { code: 'UNAUTHORIZED', message: 'Expired' });

const invalidRefresh = answerWith(401, { code: 'INVALID_REFRESH_TOKEN', message: 'Invalid refresh token' });
const onRejected = vi.fn();

beforeEach(async () => {
    onRejected.mockClear();
    onSessionRejected(onRejected);
    await startSession(OLD_TOKENS);
});

it('refreshes an expired token once for parallel requests and repeats them', async () => {
    const fetch = mockFetch(async (url, { headers }) => {
        if (url.endsWith('/auth/refresh')) return answerWith(200, NEW_TOKENS)();
        const { Authorization } = headers as Record<string, string>;
        return Authorization === 'Bearer new' ? answerWith(200, 'true')() : unauthorized();
    });

    const requests = [authorizedRequest('/a', z.boolean()), authorizedRequest('/b', z.boolean())];

    expect(await Promise.all(requests)).toEqual([true, true]);
    expect(fetch.mock.calls.filter(([url]) => url.endsWith('/auth/refresh'))).toHaveLength(1);
    expect(await getTokens()).toEqual(NEW_TOKENS);
});

it('clears the tokens and ends the session when the server rejects the refresh', async () => {
    mockFetch((url) => (url.endsWith('/auth/refresh') ? invalidRefresh() : unauthorized()));

    expect(await captureError(authorizedRequest('/a', z.boolean()))).toMatchObject({ status: 401, code: 'UNAUTHORIZED' });
    expect(await getTokens()).toBeNull();
    expect(onRejected).toHaveBeenCalledOnce();
});

it.each([
    ['400', answerWith(400, { code: 'VALIDATION_FAILED', message: 'Changed' })],
    ['403 of a proxy', answerWith(403, '<html>')],
    ['404', answerWith(404, { code: 'NOT_FOUND', message: 'Moved' })],
    ['a changed contract', answerWith(200, { token: 'new' })],
])('keeps the session and answers 401 when the refresh gets %s', async (_, answer) => {
    mockFetch((url) => (url.endsWith('/auth/refresh') ? answer() : unauthorized()));

    expect(await captureError(authorizedRequest('/a', z.boolean()))).toMatchObject({ status: 401 });
    expect(await getTokens()).toEqual(OLD_TOKENS);
    expect(onRejected).not.toHaveBeenCalled();
});

it.each([
    ['answers', answerWith(200, NEW_TOKENS)],
    ['is rejected', invalidRefresh],
])('does not touch the tokens of the next courier when an old refresh %s', async (_, answer) => {
    const nextTokens = { accessToken: 'next', refreshToken: 'refresh-next' };
    mockFetch(async (url) => {
        if (!url.endsWith('/auth/refresh')) return unauthorized();
        await startSession(nextTokens);
        return answer();
    });

    expect(await captureError(authorizedRequest('/a', z.boolean()))).toMatchObject({ status: 401 });
    expect(await getTokens()).toEqual(nextTokens);
    expect(onRejected).not.toHaveBeenCalled();
});

it('keeps the session when the connection is lost during the refresh', async () => {
    mockFetch((url) => (url.endsWith('/auth/refresh') ? offline() : unauthorized()));

    expect(isNetworkError(await captureError(authorizedRequest('/a', z.boolean())))).toBe(true);
    expect(await getTokens()).toEqual(OLD_TOKENS);
    expect(onRejected).not.toHaveBeenCalled();
});

it('ends the session when there is no refresh token', async () => {
    await clearTokens();
    mockFetch(unauthorized);

    expect(await captureError(authorizedRequest('/a', z.boolean()))).toMatchObject({ status: 401 });
    expect(onRejected).toHaveBeenCalledOnce();
});
