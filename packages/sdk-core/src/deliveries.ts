import { type LngLat, LngLatSchema } from '@app/contracts';

import type { ClientContext } from './client';
import { waitAtMost } from './deadline';
import type { DeliveryState } from './delivery-schemas';
import { createDeliverySender } from './delivery-sender';
import {
    activeVisit,
    currentVisit,
    type Delivery,
    deliveryStateDefinition,
    finishActive,
    isForgotten,
    type LocationSample,
    modeFor,
    newVisit,
    recordSamples,
    toDelivery,
    wantedMode,
    withVisit,
} from './delivery-state';
import type { HttpClient } from './http';
import { createLocationSwitch } from './location-switch';
import { createPointChunks } from './point-chunks';
import { createStore, type ReadableStore,readonly } from './store';

export interface StartDeliveryInput {
    destination: LngLat;
    label?: string;
}

export type StartDeliveryResult =
    | { status: 'started'; delivery: Delivery }
    | { status: 'already_active'; delivery: Delivery }
    | { status: 'permission_denied' }
    | { status: 'unsupported' };

export interface DeliveriesModule {
    start(input: StartDeliveryInput): Promise<StartDeliveryResult>;
    markDoorReached(): Promise<void>;
    cancel(): Promise<void>;
    dismiss(): Promise<void>;
    readonly current: ReadableStore<Delivery | null>;
    processLocations(samples: LocationSample[]): Promise<void>;
    resume(): Promise<void>;
}

export interface DeliveryTracking {
    module: DeliveriesModule;
    flush(): Promise<void>;
}

export const PROCESSING_BUDGET_MS = 10_000;
export const MAX_LABEL_LENGTH = 160;

export function createDeliveryTracking(context: ClientContext, http: HttpClient): DeliveryTracking {
    const { logger } = context;
    const location = context.location && createLocationSwitch(context.location);
    const entry = context.storage.entry('deliveries', deliveryStateDefinition);
    const current = createStore<Delivery | null>(null, (error) => logger.error('A listener of the current delivery failed', error));
    const chunks = createPointChunks(context.storage);

    const logFailure = (message: string) => (error: unknown) => logger.error(message, error);

    const show = (state: DeliveryState): DeliveryState => {
        const visit = currentVisit(state);
        const delivery = visit && toDelivery(visit);
        if (JSON.stringify(delivery) !== JSON.stringify(current.get())) current.set(delivery);
        return state;
    };
    const read = async () => show(await entry.read());
    const change = async (update: (state: DeliveryState) => DeliveryState) => show(await entry.update(update));

    const chooseMode = async () => {
        const mode = wantedMode(await read());
        return context.destroyed ? undefined : mode;
    };
    const switchFailed = logFailure('Changing the location updates failed');
    const restartLocation = async () => location?.apply(chooseMode, { force: true });
    const syncLocation = async () => location?.apply(chooseMode).catch(switchFailed);

    const flush = createDeliverySender(context, http, { read, change }, chunks, () => void syncLocation());
    const send = () => flush().catch(logFailure('Sending deliveries failed'));

    const assertUsable = () => {
        if (context.destroyed) throw new Error('The client was destroyed: a delivery cannot be started');
    };

    const finish = async (status: 'completed' | 'cancelled'): Promise<void> => {
        await change((state) => finishActive(state, status, context.clock()));
        void send();
        await syncLocation();
    };

    context.onDestroy(entry.subscribe(show));
    context.onDestroy(() => void location?.apply(async () => null, { force: true }).catch(switchFailed));
    read().catch(logFailure('Reading the saved deliveries failed'));

    return {
        flush,
        module: {
            current: readonly(current),
            async start({ destination, label }) {
                assertUsable();
                if (!LngLatSchema.safeParse(destination).success) {
                    throw new TypeError(`destination must be [longitude, latitude], got ${JSON.stringify(destination)}`);
                }
                if (!location) return { status: 'unsupported' };
                const running = activeVisit(await read());
                if (running && !isForgotten(running, context.clock())) return { status: 'already_active', delivery: toDelivery(running) };
                if ((await location.permission()) === 'denied') return { status: 'permission_denied' };
                assertUsable();

                const id = context.randomUUID();
                const now = context.clock();
                const visit = newVisit(id, [...destination], label?.trim().slice(0, MAX_LABEL_LENGTH) || null, now);
                const state = await change((before) => {
                    const active = activeVisit(before);
                    if (active && !isForgotten(active, now)) return before;
                    return { ...withVisit(finishActive(before, 'cancelled', now), visit), currentId: id };
                });
                if (state.currentId !== id) return { status: 'already_active', delivery: toDelivery(currentVisit(state)!) };

                try {
                    await restartLocation();
                } catch (error) {
                    await change((before) =>
                        before.currentId === id ? { ...finishActive(before, 'cancelled', context.clock()), currentId: null } : before,
                    );
                    void send();
                    await syncLocation();
                    throw error;
                }
                void send();
                return { status: 'started', delivery: toDelivery(visit) };
            },
            markDoorReached: () => finish('completed'),
            cancel: () => finish('cancelled'),
            async dismiss() {
                await change((state) => (state.currentId && !activeVisit(state) ? { ...state, currentId: null } : state));
                void send();
            },
            async processLocations(samples) {
                const before = activeVisit(await read());
                if (before) location?.assumeRunning(modeFor(before));
                const state = await change((latest) => (context.destroyed ? latest : recordSamples(latest, samples, context.clock())));
                await chunks.moveOut(state, change).catch(logFailure('Moving recorded points out of the delivery state failed'));
                const hasDelivery = before !== null || activeVisit(state) !== null;
                const switching = hasDelivery ? syncLocation() : restartLocation().catch(switchFailed);
                await waitAtMost(Promise.all([switching, send()]), PROCESSING_BUDGET_MS);
            },
            async resume() {
                const now = context.clock();
                const state = await change((before) => {
                    const active = activeVisit(before);
                    return active && isForgotten(active, now) ? finishActive(before, 'cancelled', now) : before;
                });
                void send();
                if (activeVisit(state)) await restartLocation();
                else await syncLocation();
            },
        },
    };
}
