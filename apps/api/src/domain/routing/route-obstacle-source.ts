import type { LngLat } from '@domain/shared/geo';

export type RouteObstacleKind = 'closed_arch' | 'incident';

export interface RouteObstacle {
    id: string;
    kind: RouteObstacleKind;
    comment: string | null;
    center: LngLat;
    ring: LngLat[];
}

export interface RouteObstacleSource {
    findAtPoints(tenantId: string, points: LngLat[], now: Date): Promise<RouteObstacle[]>;
    findCrossingLine(tenantId: string, line: LngLat[], now: Date, exceptIds: string[]): Promise<RouteObstacle[]>;
}

export const ROUTE_OBSTACLE_SOURCE = Symbol('RouteObstacleSource');
