import { API_BASE_PATH, type LngLat, RefreshResponseSchema, RegisterResponseSchema } from '@app/contracts';

import type { TokenProvider } from '../index';

export interface Courier {
    id: string;
    auth: TokenProvider & { accessToken: string; refreshToken: string };
}

export interface ApiCall {
    method: string;
    path: string;
    authorization?: string;
    body?: unknown;
}

export interface Api {
    call(request: ApiCall): Promise<Response>;
    send(request: ApiCall): Promise<unknown>;
    registerCourier(): Promise<Courier>;
}

export const ROUTE_FROM: LngLat = [24.0315, 49.8419];
export const ROUTE_TO: LngLat = [24.0297, 49.8397];

export const realFetch = globalThis.fetch;

export async function answers(url: URL): Promise<boolean> {
    const response = await realFetch(url, { signal: AbortSignal.timeout(5_000) }).catch(() => null);
    return response?.ok ?? false;
}

export function createApi(apiUrl: string): Api {
    const call = ({ method, path, authorization, body }: ApiCall): Promise<Response> => {
        const headers: Record<string, string> = body === undefined ? {} : { 'Content-Type': 'application/json' };
        if (authorization) headers.Authorization = authorization;
        return realFetch(`${apiUrl}${API_BASE_PATH}${path}`, {
            method,
            headers,
            body: body === undefined ? undefined : JSON.stringify(body),
        });
    };

    const send = async (request: ApiCall): Promise<unknown> => {
        const response = await call(request);
        if (!response.ok) throw new Error(`${request.method} ${request.path} answered ${response.status}: ${await response.text()}`);
        return response.json();
    };

    const registerCourier = async (): Promise<Courier> => {
        const body = {
            email: `sdk-contract-${crypto.randomUUID()}@example.com`,
            password: crypto.randomUUID(),
            firstName: 'Contract',
            lastName: 'Test',
            phone: { countryCode: '+380', number: '501234567' },
            gender: 'other',
            address: { city: 'Lviv', street: 'Test', houseNumber: '1', latitude: 49.84, longitude: 24.03 },
        };
        const session = RegisterResponseSchema.parse(await send({ method: 'POST', path: '/auth/register', body }));
        const auth = {
            accessToken: session.accessToken,
            refreshToken: session.refreshToken,
            getAccessToken: async () => auth.accessToken,
            refreshAccessToken: async () => {
                const { refreshToken } = auth;
                const fresh = RefreshResponseSchema.parse(await send({ method: 'POST', path: '/auth/refresh', body: { refreshToken } }));
                Object.assign(auth, fresh);
                return auth.accessToken;
            },
        };
        return { id: session.user.id, auth };
    };

    return { call, send, registerCourier };
}
