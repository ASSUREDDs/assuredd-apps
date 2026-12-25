import { vi } from 'vitest';

type FetchArgs = [url: string, init: RequestInit];

export const OFFLINE_MESSAGES = [
    'The Internet connection appears to be offline.',
    'Could not connect to the server.',
    'Unable to resolve host "api.test": No address associated with hostname',
    'timeout',
];

export const offline = failWith(OFFLINE_MESSAGES[0]);

export function mockFetch(answer: (...args: FetchArgs) => Promise<Response>) {
    const fetch = vi.fn(answer);
    globalThis.fetch = fetch as unknown as typeof globalThis.fetch;
    return fetch;
}

export function answerWith(status: number, body: unknown): () => Promise<Response> {
    return async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
}

export function failWith(message: string): () => Promise<never> {
    return async () => {
        throw new Error(`fetch failed: ${message}`);
    };
}

export function hang(_url: string, { signal }: RequestInit): Promise<never> {
    return new Promise((_, reject) => {
        const abort = () => reject(new Error('fetch failed: Fetch request has been canceled'));
        if (signal?.aborted) abort();
        signal?.addEventListener('abort', abort);
    });
}

export function breakBody(): Promise<Response> {
    const body = new ReadableStream({ pull: (controller) => controller.error(new Error('The network connection was lost.')) });
    return Promise.resolve(new Response(body));
}

export function hangBody(_url: string, { signal }: RequestInit): Promise<Response> {
    const body = new ReadableStream({
        start: (controller) => signal?.addEventListener('abort', () => controller.error(new Error('The operation was aborted.'))),
    });
    return Promise.resolve(new Response(body));
}

export function pauseAnswer(answer: () => Promise<Response>) {
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => {
        release = resolve;
    });
    return { wait: () => released.then(answer), release };
}

export function captureError(promise: Promise<unknown>): Promise<unknown> {
    return promise.then(
        () => {
            throw new Error('The request did not fail');
        },
        (error: unknown) => error,
    );
}
