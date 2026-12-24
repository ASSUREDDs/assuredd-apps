import { CheckRouteResponseSchema, type LngLat, type RouteChangeReason, type RoutePlan, RoutePlanSchema } from '@app/contracts';

import type { ClientContext } from './client';
import { AssureddError, isSignedOut, isTransientError, isUndelivered } from './errors';
import type { HttpClient } from './http';
import type { Notifier } from './notifier';
import { createStore, type ReadableStore,readonly } from './store';

export const ROUTE_CHECK_INTERVAL_MS = 25_000;
export const ROUTE_RETRY_INTERVAL_MS = 5_000;
export const POSITION_POLL_INTERVAL_MS = 1_000;
export const SLOW_CHECK_MS = 400;
const MAX_KNOWN_AVOIDED = 100;

export interface RouteWatchOptions {
    to: LngLat;
    from: () => LngLat | null;
    useEntrance?: boolean;
}

export interface RouteState {
    status: 'loading' | 'ready' | 'error';
    plan: RoutePlan | null;
    error: AssureddError | null;
    notice: RouteChangeReason[] | null;
    isUpdating: boolean;
}

export interface RouteWatcher {
    readonly state: ReadableStore<RouteState>;
    checkNow(): Promise<void>;
    dismissNotice(): void;
    stop(): void;
}

interface RouteAnswer {
    changes: Partial<RouteState>;
    isFailed: boolean;
}

type Rerun = 'never' | 'if_failed' | 'always';

const INITIAL_STATE: RouteState = { status: 'loading', plan: null, error: null, notice: null, isUpdating: false };

function subjectOf(reason: RouteChangeReason): string {
    switch (reason.type) {
        case 'obstacle_added':
            return reason.obstacle.id;
        case 'obstacle_removed':
            return reason.obstacleId;
        case 'destination_changed':
            return 'destination';
    }
}

export function mergeReasons(seen: RouteChangeReason[] | null, latest: RouteChangeReason[]): RouteChangeReason[] | null {
    const merged = [...(seen ?? [])];
    for (const reason of latest) {
        const index = merged.findIndex((other) => subjectOf(other) === subjectOf(reason));
        if (index === -1) merged.push(reason);
        else if (merged[index]!.type !== reason.type) merged.splice(index, 1);
    }
    return merged.length ? merged : null;
}

export function createRouteWatcher(context: ClientContext, http: HttpClient, serverChanges: Notifier, options: RouteWatchOptions): RouteWatcher {
    const { logger } = context;
    const { useEntrance } = options;
    const to: LngLat = [...options.to];
    const state = createStore(INITIAL_STATE, (error) => logger.error('A listener of the route state failed', error));
    let isStopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running: Promise<void> | null = null;
    let request: AbortController | null = null;
    let rerun: Rerun = 'never';
    let hasPosition = true;
    let wasOnline: boolean | undefined;

    const patch = (changes: Partial<RouteState>) => {
        if (isStopped) return;
        const current = state.get();
        const next = { ...current, ...changes };
        const isChanged = (Object.keys(changes) as (keyof RouteState)[]).some((key) => !Object.is(current[key], next[key]));
        if (isChanged) state.set(next);
    };

    const readPosition = (): LngLat | null => {
        try {
            return options.from();
        } catch (error) {
            logger.error('Reading the position for a route failed', error);
            return null;
        }
    };

    const requestRoute = async (from: LngLat, signal: AbortSignal): Promise<Partial<RouteState>> => {
        const { plan } = state.get();
        if (!plan) {
            const first = await http.request({ method: 'POST', path: '/routes', body: { from, to, useEntrance }, schema: RoutePlanSchema, signal });
            return { status: 'ready', plan: first, error: null };
        }
        const known = { version: plan.version, avoidedObstacleIds: plan.avoided.slice(0, MAX_KNOWN_AVOIDED).map((obstacle) => obstacle.id) };
        const result = await http.request({
            method: 'POST',
            path: '/routes/check',
            body: { from, to, useEntrance, known },
            schema: CheckRouteResponseSchema,
            signal,
        });
        if (result.status === 'unchanged') return { status: 'ready', error: null };
        return { status: 'ready', plan: result.plan, error: null, notice: mergeReasons(state.get().notice, result.reasons) };
    };

    const toAssureddError = (cause: unknown): AssureddError => {
        if (cause instanceof AssureddError) return cause;
        logger.error('Checking a route failed unexpectedly', cause);
        return new AssureddError({ status: null, code: 'INTERNAL_ERROR', message: 'Checking the route failed', cause });
    };

    const ask = async (from: LngLat, signal: AbortSignal): Promise<RouteAnswer> => {
        try {
            return { changes: await requestRoute(from, signal), isFailed: false };
        } catch (cause) {
            if (signal.aborted) return { changes: {}, isFailed: true };
            const error = toAssureddError(cause);
            const isTemporary = isUndelivered(error) && !isSignedOut(error);
            return { changes: isTemporary && state.get().plan ? {} : { status: 'error', error }, isFailed: isTemporary };
        }
    };

    const showUpdating = () => patch({ isUpdating: state.get().status !== 'loading' });

    const run = async (): Promise<void> => {
        rerun = 'never';
        const from = readPosition();
        hasPosition = from !== null;
        if (!from) return patch({ isUpdating: false });

        const loader = setTimeout(showUpdating, SLOW_CHECK_MS);
        request = new AbortController();
        const { changes, isFailed } = await ask(from, request.signal);
        request = null;
        clearTimeout(loader);
        if ((rerun as Rerun) === 'if_failed') rerun = isFailed ? 'always' : 'never';
        patch({ ...changes, isUpdating: (rerun as Rerun) === 'always' });
    };

    const nextDelay = (): number => {
        if (!hasPosition) return POSITION_POLL_INTERVAL_MS;
        const { plan, error } = state.get();
        return !plan && isTransientError(error) ? ROUTE_RETRY_INTERVAL_MS : ROUTE_CHECK_INTERVAL_MS;
    };

    const check = (whenRunning: Rerun): Promise<void> => {
        if (isStopped) return Promise.resolve();
        clearTimeout(timer);
        if (running) {
            if (rerun !== 'always') rerun = whenRunning;
            return running;
        }
        running = run().finally(() => {
            running = null;
            if (rerun === 'always') return check('never');
            if (!isStopped) timer = setTimeout(() => void check('never'), nextDelay());
        });
        return running;
    };

    const onNetworkChange = (isOnline: boolean) => {
        const before = wasOnline;
        wasOnline = isOnline;
        if (!isOnline || before === true) return;
        if (before === false) request?.abort();
        void check('if_failed');
    };

    const unsubscribers: ((() => void) | undefined)[] = [];
    const guard = (message: string, action: () => void) => {
        try {
            action();
        } catch (error) {
            logger.error(message, error);
        }
    };

    unsubscribers.push(
        serverChanges.subscribe(() => {
            showUpdating();
            void check('always');
        }),
    );
    guard('Subscribing to the network state failed', () => unsubscribers.push(context.network?.subscribe(onNetworkChange)));
    const watcher: RouteWatcher = {
        state: readonly(state),
        checkNow: () => check('if_failed'),
        dismissNotice: () => patch({ notice: null }),
        stop() {
            patch({ isUpdating: false });
            isStopped = true;
            clearTimeout(timer);
            request?.abort();
            for (const unsubscribe of unsubscribers.splice(0)) {
                guard('Unsubscribing a route watcher failed', () => unsubscribe?.());
            }
        },
    };
    if (context.destroyed) watcher.stop();
    else void check('never');
    return watcher;
}
