import type { Obstacle } from '@app/contracts';

export interface SentRequest {
    method: string;
    path: string;
    query: Record<string, string>;
    key: string | undefined;
    body: string | undefined;
    signal: AbortSignal;
}

export type Reply = (sent: SentRequest) => Response | Promise<Response>;

export interface FakeServer {
    reply: Reply;
    sent: SentRequest[];
    fetch: typeof fetch;
}

export const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

export const refuse = (status: number, code: string) => json(status, { code, message: code });

export const offline: Reply = () => Promise.reject(new TypeError('Network request failed'));

export function createFakeServer(reply: Reply): FakeServer {
    const server: FakeServer = {
        reply,
        sent: [],
        fetch: async (url, init = {}) => {
            const { pathname, searchParams } = new URL(String(url));
            const sent: SentRequest = {
                method: init.method ?? 'GET',
                path: pathname,
                query: Object.fromEntries(searchParams),
                key: (init.headers as Record<string, string>)['Idempotency-Key'],
                body: init.body as string | undefined,
                signal: init.signal!,
            };
            server.sent.push(sent);
            return server.reply(sent);
        },
    };
    return server;
}

export function fakeObstacle(number: number, overrides: Partial<Obstacle> = {}): Obstacle {
    return {
        id: `11111111-1111-4111-8111-${String(number).padStart(12, '0')}`,
        kind: 'closed_arch',
        status: 'active',
        center: [30.5, 50.4],
        radiusM: 10,
        geometry: { type: 'Polygon', coordinates: [[[30.5, 50.4], [30.6, 50.4], [30.6, 50.5], [30.5, 50.4]]] },
        comment: null,
        createdBy: '22222222-2222-4222-8222-222222222222',
        createdAt: new Date(Date.UTC(2026, 0, 1) + number * 1_000).toISOString(),
        expiresAt: null,
        confirmations: { stillRelevant: 0, noLongerRelevant: 0 },
        myVote: null,
        ...overrides,
    };
}
