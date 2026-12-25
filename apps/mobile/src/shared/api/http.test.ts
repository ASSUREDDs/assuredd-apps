import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { answerWith, breakBody, captureError, failWith, hang, hangBody, mockFetch, OFFLINE_MESSAGES } from '../testing/network';
import { isNetworkError, isTransientError } from './errors';
import { request } from './http';

const ItemSchema = z.object({ id: z.string() });

beforeEach(() => {
    vi.useFakeTimers();
});

describe('request: answers of the API', () => {
    it('sends the token and parses the body', async () => {
        const fetch = mockFetch(answerWith(200, { id: 'a' }));

        expect(await request('/items', ItemSchema, { accessToken: 'token' })).toEqual({ id: 'a' });
        expect(fetch.mock.calls[0][0]).toBe('http://api.test/v1/items');
        expect(fetch.mock.calls[0][1].headers).toMatchObject({ Authorization: 'Bearer token' });
    });

    it('returns null for 204', async () => {
        mockFetch(async () => new Response(null, { status: 204 }));
        expect(await request('/items', z.null())).toBeNull();
    });

    it('keeps the status and code of a refusal', async () => {
        mockFetch(answerWith(422, { code: 'ROUTE_TOO_LONG', message: 'Too far' }));
        const error = await captureError(request('/items', ItemSchema));

        expect(error).toMatchObject({ status: 422, code: 'ROUTE_TOO_LONG', message: 'Too far' });
        expect(isTransientError(error)).toBe(false);
    });

    it('treats a 503 page of a proxy as a temporary server error', async () => {
        mockFetch(answerWith(503, '<html>'));
        const error = await captureError(request('/items', ItemSchema));

        expect(error).toMatchObject({ status: 503 });
        expect(isNetworkError(error)).toBe(false);
        expect(isTransientError(error)).toBe(true);
    });

    it('does not repeat an answer that breaks the contract', async () => {
        mockFetch(answerWith(200, { name: 'a' }));
        const error = await captureError(request('/items', ItemSchema));

        expect(String(error)).toMatch(/contract/);
        expect(isTransientError(error)).toBe(false);
    });
});

describe('request: network errors', () => {
    it.each(OFFLINE_MESSAGES)('recognises "%s"', async (message) => {
        mockFetch(failWith(message));
        const error = await captureError(request('/items', ItemSchema));

        expect(isNetworkError(error)).toBe(true);
        expect(isTransientError(error)).toBe(true);
    });

    it.each([
        ['the answer does not start', hang],
        ['the body does not end', hangBody],
    ])('times out when %s', async (_, answer) => {
        mockFetch(answer);
        const error = captureError(request('/items', ItemSchema, { timeoutMs: 1_000 }));
        await vi.advanceTimersByTimeAsync(1_000);

        expect(isNetworkError(await error)).toBe(true);
    });

    it.each([
        ['a connection lost while the body is read', breakBody],
        ['a Wi-Fi sign-in page', answerWith(200, '<html>')],
    ])('recognises %s', async (_, answer) => {
        mockFetch(answer);
        expect(isNetworkError(await captureError(request('/items', ItemSchema)))).toBe(true);
    });
});

describe('request: cancellation', () => {
    it('is not a network error when the caller cancels', async () => {
        mockFetch(hang);
        const controller = new AbortController();
        const error = captureError(request('/items', ItemSchema, { signal: controller.signal }));
        controller.abort();

        expect(isNetworkError(await error)).toBe(false);
    });

    it('is not a network error when the caller cancelled before the request', async () => {
        mockFetch(hang);
        const error = await captureError(request('/items', ItemSchema, { signal: AbortSignal.abort() }));

        expect(isNetworkError(error)).toBe(false);
    });

    it('keeps the timeout when the caller passes a signal', async () => {
        mockFetch(hang);
        const { signal } = new AbortController();
        const error = captureError(request('/items', ItemSchema, { signal, timeoutMs: 1_000 }));
        await vi.advanceTimersByTimeAsync(1_000);

        expect(isNetworkError(await error)).toBe(true);
    });
});
