import type { LngLat } from '@domain/shared/geo';

export interface RouteQuery {
    from: LngLat;
    to: LngLat;
    avoidZones: LngLat[][];
}

export interface RouteResult {
    line: LngLat[];
    distanceM: number;
    durationS: number;
}

export interface RouteProvider {
    route(query: RouteQuery): Promise<RouteResult | null>;
}

export const ROUTE_PROVIDER = Symbol('RouteProvider');
