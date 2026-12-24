import { API_BASE_PATH } from '@app/contracts';

import { type AddressesModule, createAddressesModule } from './addresses';
import type { TokenProvider } from './auth';
import { createDeliveryTracking, type DeliveriesModule } from './deliveries';
import { createDurableStorage, type DurableStorage } from './durable';
import { createEntrancesModule, type EntrancesModule } from './entrances';
import { createHttpClient } from './http';
import { createNotifier } from './notifier';
import { createObstaclesModule, type ObstaclesModule } from './obstacles';
import type { LocationUpdates, Logger, NetworkMonitor, PlatformAdapters } from './platform';
import { createRoutesModule, type RoutesModule } from './routes';
import { createSyncModule, type SyncModule } from './sync';
import { defaultRandomUUID } from './uuid';
import { createWriteQueue } from './write-queue';

export interface AssureddClientOptions {
    baseUrl: string;
    auth: TokenProvider;
    platform: PlatformAdapters;
    courierId?: string;
    requestTimeoutMs?: number;
    logger?: Logger;
}

export interface AssureddClient {
    readonly obstacles: ObstaclesModule;
    readonly entrances: EntrancesModule;
    readonly routes: RoutesModule;
    readonly addresses: AddressesModule;
    readonly deliveries: DeliveriesModule;
    readonly sync: SyncModule;
    destroy(): void;
}

export interface ClientContext {
    readonly baseUrl: string;
    readonly auth: TokenProvider;
    readonly storage: DurableStorage;
    readonly location?: LocationUpdates;
    readonly network?: NetworkMonitor;
    readonly clock: () => Date;
    readonly randomUUID: () => string;
    readonly requestTimeoutMs: number;
    readonly logger: Logger;
    readonly destroyed: boolean;
    onDestroy(cleanup: () => void): void;
    destroy(): void;
}

export const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;

const consoleLogger: Logger = {
    warn: (message, details) => console.warn(`[assuredd] ${message}`, ...(details === undefined ? [] : [details])),
    error: (message, details) => console.error(`[assuredd] ${message}`, ...(details === undefined ? [] : [details])),
};

function normalizeBaseUrl(baseUrl: string): string {
    const trimmed = typeof baseUrl === 'string' ? baseUrl.trim().replace(/\/+$/, '') : '';
    if (!/^https?:\/\/[^/\s?#]+(\/[^\s?#]*)?$/.test(trimmed)) {
        throw new TypeError(`baseUrl must be an http(s) origin, got "${String(baseUrl)}"`);
    }
    if (trimmed.endsWith(API_BASE_PATH)) {
        throw new TypeError(`baseUrl must not include the API version: the SDK adds ${API_BASE_PATH} itself`);
    }
    return trimmed;
}

export function createClientContext(options: AssureddClientOptions): ClientContext {
    const baseUrl = normalizeBaseUrl(options.baseUrl);
    if (typeof options.auth?.getAccessToken !== 'function') {
        throw new TypeError('auth must implement getAccessToken()');
    }
    const platform = options.platform;
    const storage = platform?.storage;
    if (!storage || typeof storage.get !== 'function' || typeof storage.set !== 'function' || typeof storage.remove !== 'function') {
        throw new TypeError('platform.storage must implement get, set and remove');
    }
    const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    if (!Number.isFinite(requestTimeoutMs) || requestTimeoutMs <= 0) {
        throw new TypeError(`requestTimeoutMs must be a positive number, got ${requestTimeoutMs}`);
    }
    if (options.courierId !== undefined && (typeof options.courierId !== 'string' || options.courierId.trim() === '')) {
        throw new TypeError(`courierId must be a non-empty string, got ${JSON.stringify(options.courierId)}`);
    }

    const cleanups: (() => void)[] = [];
    let destroyed = false;
    const logger = options.logger ?? consoleLogger;
    const durable = createDurableStorage(storage, { namespace: options.courierId, logger });

    return {
        baseUrl,
        auth: options.auth,
        storage: durable,
        location: platform.location,
        network: platform.network,
        clock: platform.clock ?? (() => new Date()),
        randomUUID: platform.randomUUID ?? defaultRandomUUID(),
        requestTimeoutMs,
        logger,
        get destroyed() {
            return destroyed;
        },
        onDestroy(cleanup) {
            if (destroyed) {
                cleanup();
                return;
            }
            cleanups.push(cleanup);
        },
        destroy() {
            if (destroyed) return;
            destroyed = true;
            for (const cleanup of cleanups.splice(0).reverse()) {
                try {
                    cleanup();
                } catch (error) {
                    logger.error('cleanup failed during destroy()', error);
                }
            }
        },
    };
}

export function createAssureddClient(options: AssureddClientOptions): AssureddClient {
    const context = createClientContext(options);
    const http = createHttpClient(context);
    const queue = createWriteQueue(context, http);
    const tracking = createDeliveryTracking(context, http);
    const serverChanges = createNotifier();
    queue.onApplied(() => serverChanges.notify());
    return {
        obstacles: createObstaclesModule(context, http, queue),
        entrances: createEntrancesModule(http, queue, serverChanges),
        routes: createRoutesModule(context, http, serverChanges),
        addresses: createAddressesModule(http),
        deliveries: tracking.module,
        sync: createSyncModule(context, http, queue, tracking),
        destroy: () => context.destroy(),
    };
}
