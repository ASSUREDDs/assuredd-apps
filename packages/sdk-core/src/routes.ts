import { CheckRouteResponseSchema, type LngLat, type RouteChangeReason, type RoutePlan, RoutePlanSchema } from '@app/contracts';

import type { ClientContext } from './client';
import { type AssureddError, isUndelivered } from './errors';
import type { HttpClient } from './http';
import { createStore, type ReadableStore,readonly } from './store';
import type { WriteQueue } from './write-queue';

export const ROUTE_CHECK_INTERVAL_MS = 25_000;
export const ROUTE_RETRY_INTERVAL_MS = 5_000;
export const POSITION_POLL_INTERVAL_MS = 1_000;
export const SLOW_CHECK_MS = 400;
const MAX_KNOWN_AVOIDED = 100;

export interface RouteBuildRequest {
    from: LngLat;
    to: LngLat;
    useEntrance?: boolean;
}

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

export interface RoutesModule {
    build(request: RouteBuildRequest): Promise<RoutePlan>;
    watch(options: RouteWatchOptions): RouteWatcher;
}

const obstacleOf = (reason: RouteChangeReason): string | null => {
    if (reason.type === 'obstacle_added') return reason.obstacle.id;
    return reason.type === 'obstacle_removed' ? reason.obstacleId : null;
};

export function mergeReasons(seen: RouteChangeReason[] | null, latest: RouteChangeReason[]): RouteChangeReason[] | null {
    const merged = [...(seen ?? [])];
    for (const reason of latest) {
        const index = merged.findIndex((other) => obstacleOf(other) === obstacleOf(reason));
        if (index === -1) merged.push(reason);
        else if (merged[index]!.type !== reason.type) merged.splice(index, 1);
    }
    return merged.length ? merged : null;
}

export function createRoutesModule(context: ClientContext, http: HttpClient, queue: WriteQueue): RoutesModule {
    const { logger } = context;
    const activeWatchers = new Set<RouteWatcher>();
    context.onDestroy(() => {
        for (const watcher of [...activeWatchers]) watcher.stop();
    });

    const build = ({ from, to, useEntrance }: RouteBuildRequest, signal?: AbortSignal): Promise<RoutePlan> =>
        http.request({ method: 'POST', path: '/routes', body: { from, to, useEntrance }, schema: RoutePlanSchema, signal });

    const watch = (options: RouteWatchOptions): RouteWatcher => {
        const { useEntrance } = options;
        const to: LngLat = [...options.to];
        const state = createStore<RouteState>({ status: 'loading', plan: null, error: null, notice: null, isUpdating: false }, (error) =>
            logger.error('A listener of the route state failed', error),
        );
        const controller = new AbortController();
        const { signal } = controller;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let running: Promise<void> | null = null;
        let isOutdated = false;

        const patch = (changes: Partial<RouteState>) => {
            if (signal.aborted) return;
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

        const ask = async (from: LngLat): Promise<Partial<RouteState>> => {
            const { plan } = state.get();
            try {
                if (!plan) return { status: 'ready', plan: await build({ from, to, useEntrance }, signal), error: null };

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
            } catch (error) {
                if (plan && isUndelivered(error)) return {};
                return { status: 'error', error: error as AssureddError };
            }
        };

        const showUpdating = () => patch({ isUpdating: state.get().status !== 'loading' });

        const run = async (): Promise<void> => {
            isOutdated = false;
            const from = readPosition();
            if (!from) return patch({ isUpdating: false });
            const loader = setTimeout(showUpdating, SLOW_CHECK_MS);
            const changes = await ask(from);
            clearTimeout(loader);
            patch({ ...changes, isUpdating: isOutdated });
        };

        const nextDelay = (): number => {
            const { plan, status, error } = state.get();
            if (plan) return ROUTE_CHECK_INTERVAL_MS;
            if (status === 'loading') return POSITION_POLL_INTERVAL_MS;
            return isUndelivered(error) ? ROUTE_RETRY_INTERVAL_MS : ROUTE_CHECK_INTERVAL_MS;
        };

        const check = (): Promise<void> => {
            if (signal.aborted) return Promise.resolve();
            clearTimeout(timer);
            running ??= run().finally(() => {
                running = null;
                if (isOutdated) return check();
                schedule();
            });
            return running;
        };

        const schedule = () => {
            if (!signal.aborted) timer = setTimeout(() => void check(), nextDelay());
        };

        const checkAfterWrite = () => {
            isOutdated = running !== null;
            showUpdating();
            void check();
        };

        const stopListening = [
            queue.onApplied(checkAfterWrite),
            context.network?.subscribe((online) => {
                if (online) void check();
            }),
        ];

        const watcher: RouteWatcher = {
            state: readonly(state),
            checkNow: check,
            dismissNotice: () => patch({ notice: null }),
            stop() {
                patch({ isUpdating: false });
                clearTimeout(timer);
                controller.abort();
                for (const stop of stopListening) stop?.();
                activeWatchers.delete(watcher);
            },
        };
        activeWatchers.add(watcher);
        if (context.destroyed) watcher.stop();
        else void check();
        return watcher;
    };

    return { build: (request) => build(request), watch };
}
