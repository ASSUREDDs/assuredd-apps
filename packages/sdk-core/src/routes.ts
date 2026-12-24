import { type LngLat, type RoutePlan, RoutePlanSchema } from '@app/contracts';

import type { ClientContext } from './client';
import type { HttpClient } from './http';
import type { Notifier } from './notifier';
import { createRouteWatcher, type RouteWatcher, type RouteWatchOptions } from './route-watcher';

export interface RouteBuildRequest {
    from: LngLat;
    to: LngLat;
    useEntrance?: boolean;
}

export interface RoutesModule {
    build(request: RouteBuildRequest): Promise<RoutePlan>;
    watch(options: RouteWatchOptions): RouteWatcher;
}

export function createRoutesModule(context: ClientContext, http: HttpClient, serverChanges: Notifier): RoutesModule {
    const active = new Set<RouteWatcher>();
    context.onDestroy(() => {
        for (const watcher of [...active]) watcher.stop();
    });

    return {
        build: ({ from, to, useEntrance }) =>
            http.request({ method: 'POST', path: '/routes', body: { from, to, useEntrance }, schema: RoutePlanSchema }),
        watch(options) {
            const watcher = createRouteWatcher(context, http, serverChanges, options);
            const tracked: RouteWatcher = {
                ...watcher,
                stop() {
                    active.delete(tracked);
                    watcher.stop();
                },
            };
            if (!context.destroyed) active.add(tracked);
            return tracked;
        },
    };
}
