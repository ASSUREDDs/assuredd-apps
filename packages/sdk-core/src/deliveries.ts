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
    type UnsentTotals,
    unsentTotals,
    wantedMode,
    withVisit,
} from './delivery-state';
import type { AssureddError } from './errors';
import type { HttpClient } from './http';
import { createLocationSwitch } from './location-switch';
import { createNotifier } from './notifier';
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
    readonly pending: ReadableStore<UnsentTotals>;
    readonly lastError: ReadableStore<AssureddError | null>;
    onSent(listener: () => void): () => void;
    flush(): Promise<void>;
    stopLocation(): Promise<void>;
}

export const PROCESSING_BUDGET_MS = 10_000;
export const MAX_LABEL_LENGTH = 160;

export function createDeliveryTracking(context: ClientContext, http: HttpClient): DeliveryTracking {
    const { logger } = context;
    const location = context.location && createLocationSwitch(context.location);
    const entry = context.storage.entry('deliveries', deliveryStateDefinition);
    const current = createStore<Delivery | null>(null, (error) => logger.error('A listener of the current delivery failed', error));
    const pending = createStore<UnsentTotals>({ events: 0, points: 0 });
    const lastError = createStore<AssureddError | null>(null);
    const sent = createNotifier();
    const chunks = createPointChunks(context.storage);

    let isHalted = false;

    const logFailure = (message: string) => (error: unknown) => logger.error(message, error);

    const show = (state: DeliveryState): DeliveryState => {
        const visit = currentVisit(state);
        const delivery = visit && toDelivery(visit);
        if (JSON.stringify(delivery) !== JSON.stringify(current.get())) current.set(delivery);
        pending.set(unsentTotals(state));
        if (!activeVisit(state)) isHalted = false;
        return state;
    };
    const read = async () => show(await entry.read());
    const change = async (update: (state: DeliveryState) => DeliveryState) => show(await entry.update(update));

    const chooseMode = async () => {
        const mode = isHalted ? null : wantedMode(await read());
        return context.destroyed ? undefined : mode;
    };
    const switchFailed = logFailure('Changing the location updates failed');
    const restartLocation = async () => location?.apply(chooseMode, { force: true });
    const syncLocation = async () => location?.apply(chooseMode).catch(switchFailed);

    const flush = createDeliverySender(context, http, { read, change }, chunks, {
        sent: () => sent.notify(),
        refused: (error) => lastError.set(error),
        visitDropped: () => void syncLocation(),
    });
    const send = () => flush().catch(logFailure('Sending deliveries failed'));

    const assertUsable = (session: AbortSignal) => {
        if (context.destroyed) throw new Error('The client was destroyed: a delivery cannot be started');
        if (session.aborted) throw new Error('sync.clear() was called: the delivery was not started');
    };

    const finish = async (status: 'completed' | 'cancelled'): Promise<void> => {
        await change((state) => finishActive(state, status, context.clock()));
        void send();
        await syncLocation();
    };

    context.onDestroy(entry.subscribe(show));
    context.onDestroy(context.storage.onClear(() => lastError.set(null)));
    context.onDestroy(() => void location?.apply(async () => null, { force: true }).catch(switchFailed));
    read().catch(logFailure('Reading the saved deliveries failed'));

    return {
        pending: readonly(pending),
        lastError: readonly(lastError),
        onSent: (listener) => sent.subscribe(listener),
        flush,
        async stopLocation() {
            isHalted = true;
            await restartLocation().catch(switchFailed);
        },
        module: {
            current: readonly(current),
            async start({ destination, label }) {
                const { session } = context.storage;
                assertUsable(session);
                if (!LngLatSchema.safeParse(destination).success) {
                    throw new TypeError(`destination must be [longitude, latitude], got ${JSON.stringify(destination)}`);
                }
                if (!location) return { status: 'unsupported' };
                const running = activeVisit(await read());
                if (running && !isForgotten(running, context.clock())) return { status: 'already_active', delivery: toDelivery(running) };
                if ((await location.permission()) === 'denied') return { status: 'permission_denied' };
                assertUsable(session);

                const id = context.randomUUID();
                const now = context.clock();
                const visit = newVisit(id, [...destination], label?.trim().slice(0, MAX_LABEL_LENGTH) || null, now);
                const state = await change((before) => {
                    const active = activeVisit(before);
                    if (active && !isForgotten(active, now)) return before;
                    return { ...withVisit(finishActive(before, 'cancelled', now), visit), currentId: id };
                });
                if (state.currentId !== id) return { status: 'already_active', delivery: toDelivery(currentVisit(state)!) };

                assertUsable(session);
                isHalted = false;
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
                assertUsable(session);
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
                isHalted = false;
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
