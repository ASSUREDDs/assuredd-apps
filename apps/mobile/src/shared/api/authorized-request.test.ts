import { beforeEach, expect, it } from 'vitest';
import { z } from 'zod';

import { answerWith, captureError, mockFetch, offline } from '../testing/network';
import { authorizedRequest } from './authorized-request';
import { isNetworkError } from './errors';
import { clearTokens, getTokens, setTokens } from './token-storage';

const OLD_TOKENS = { accessToken: 'old', refreshToken: 'refresh-old' };
const NEW_TOKENS = { accessToken: 'new', refreshToken: 'refresh-new' };

const unauthorized = answerWith(401, { code: 'UNAUTHORIZED', message: 'Expired' });

beforeEach(() => setTokens(OLD_TOKENS));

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

it('clears the tokens when the server rejects the refresh', async () => {
    mockFetch(unauthorized);

    expect(await captureError(authorizedRequest('/a', z.boolean()))).toMatchObject({ status: 401 });
    expect(await getTokens()).toBeNull();
});

it('keeps the tokens when the connection is lost during the refresh', async () => {
    mockFetch((url) => (url.endsWith('/auth/refresh') ? offline() : unauthorized()));

    expect(isNetworkError(await captureError(authorizedRequest('/a', z.boolean())))).toBe(true);
    expect(await getTokens()).toEqual(OLD_TOKENS);
});

it('answers 401 when there is no refresh token', async () => {
    await clearTokens();
    mockFetch(unauthorized);

    expect(await captureError(authorizedRequest('/a', z.boolean()))).toMatchObject({ status: 401 });
});
