import { API_BASE_PATH, type LngLat, type Visit, VisitSchema } from '@app/contracts';
import { afterAll, afterEach, beforeAll, expect, inject, vi } from 'vitest';

import { type AssureddClient, createAssureddClient } from '../index';
import { createFakeLocation, createFakeNetwork, createMemoryStorage, type MemoryStorage } from '../testing';
import { type Courier, createApi, realFetch } from './api';

declare module 'vitest' {
    interface ProvidedContext {
        apiUrl: string;
        geocoderUrl: string;
        needsRoutes: boolean;
        hasRoutes: boolean;
    }
}

export interface Exchange {
    request: string;
    key: string | null;
    status: number;
}

export interface Wire {
    isOnline: boolean;
    loseAnswerOf: RegExp | null;
    exchanges: Exchange[];
}

export interface DeviceOptions {
    storage?: MemoryStorage;
    clock?: () => Date;
    randomUUID?: () => string;
}

export interface Device {
    client: AssureddClient;
    storage: MemoryStorage;
    goOnline(): void;
    goOffline(): void;
}

interface Created {
    path: string;
    authorization: string;
}

const apiUrl = inject('apiUrl');
export const api = createApi(apiUrl);
export const hasRoutes = inject('hasRoutes');
export const wire: Wire = { isOnline: true, loseAnswerOf: null, exchanges: [] };

const REMOVABLE = /^POST \/(obstacles|entrances)$/;

const created: Created[] = [];
const clients: AssureddClient[] = [];
const loggedErrors: string[] = [];

async function wiredFetch(url: string | URL | Request, init: RequestInit = {}): Promise<Response> {
    if (!wire.isOnline) throw new TypeError('Network request failed');
    const headers = new Headers(init.headers);
    const path = String(url).replace(`${apiUrl}${API_BASE_PATH}`, '').split('?')[0]!;
    const request = `${init.method} ${path}`;

    const response = await realFetch(url, init);
    wire.exchanges.push({ request, key: headers.get('Idempotency-Key'), status: response.status });
    if (response.status === 201 && REMOVABLE.test(request)) {
        const { id } = (await response.clone().json()) as { id: string };
        created.push({ path: `${path}/${id}`, authorization: headers.get('Authorization')! });
    }
    if (wire.loseAnswerOf?.test(request)) {
        wire.loseAnswerOf = null;
        throw new TypeError('The answer was lost');
    }
    return response;
}

async function removeCreated(): Promise<void> {
    const left: string[] = [];
    for (const { path, authorization } of created.splice(0)) {
        const status = await api.call({ method: 'DELETE', path, authorization }).then((response) => response.status, String);
        if (status !== 204 && status !== 404) left.push(`${path}: ${status}`);
    }
    expect(left, 'left on the server').toEqual([]);
}

export async function readVisit(courier: Courier, id: string): Promise<Visit> {
    return VisitSchema.parse(await api.send({ method: 'GET', path: `/visits/${id}`, authorization: `Bearer ${courier.auth.accessToken}` }));
}

export function openDevice(courier: Courier, { storage = createMemoryStorage(), clock, randomUUID }: DeviceOptions = {}): Device {
    const network = createFakeNetwork();
    const client = createAssureddClient({
        baseUrl: apiUrl,
        auth: courier.auth,
        courierId: courier.id,
        platform: { storage, location: createFakeLocation(), network, clock, randomUUID },
        logger: { warn: () => {}, error: (message, details) => loggedErrors.push(`${message}: ${String(details)}`) },
    });
    clients.push(client);
    const setOnline = (isOnline: boolean) => {
        wire.isOnline = isOnline;
        network.setOnline(isOnline);
    };
    return { client, storage, goOnline: () => setOnline(true), goOffline: () => setOnline(false) };
}

export function shifted([lng, lat]: LngLat, east: number, north: number): LngLat {
    return [Number((lng + east).toFixed(6)), Number((lat + north).toFixed(6))];
}

export function randomPlace(): LngLat {
    return shifted([33, 47], Math.random(), Math.random());
}

export function exchangesOf(request: RegExp): Exchange[] {
    return wire.exchanges.filter((exchange) => request.test(exchange.request));
}

beforeAll(() => {
    vi.stubGlobal('fetch', wiredFetch);
});

afterEach(() => {
    for (const client of clients.splice(0)) client.destroy();
    Object.assign(wire, { isOnline: true, loseAnswerOf: null, exchanges: [] });
    expect(loggedErrors.splice(0), 'errors logged by the SDK').toEqual([]);
});

afterAll(removeCreated);
