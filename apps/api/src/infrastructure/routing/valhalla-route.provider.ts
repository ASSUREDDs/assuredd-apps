import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { RoutingUnavailableError } from '@domain/routing/domain-error';
import type { RouteProvider, RouteQuery, RouteResult } from '@domain/routing/route-provider';
import type { Env } from '@infrastructure/config';

import { decodePolyline } from './polyline';
import { ValhallaErrorSchema, ValhallaTripSchema } from './valhalla-route.schema';

const REQUEST_TIMEOUT_MS = 10_000;
const UNCONNECTED_REGIONS = 170;
const NO_EDGES_NEAR_POINT = 171;
const NO_PATH = 442;
const NO_ROUTE_ERROR_CODES = [UNCONNECTED_REGIONS, NO_EDGES_NEAR_POINT, NO_PATH];

@Injectable()
export class ValhallaRouteProvider implements RouteProvider {
    constructor(private readonly config: ConfigService<Env, true>) {}

    async route(query: RouteQuery): Promise<RouteResult | null> {
        const baseUrl = this.config.get('VALHALLA_URL', { infer: true });
        if (!baseUrl) throw new RoutingUnavailableError('VALHALLA_URL is not configured');

        const body = {
            locations: [
                { lon: query.from[0], lat: query.from[1] },
                { lon: query.to[0], lat: query.to[1] },
            ],
            costing: 'pedestrian',
            ...(query.avoidZones.length > 0 ? { exclude_polygons: query.avoidZones } : {}),
        };

        let response: Response;
        try {
            response = await fetch(`${baseUrl}/route`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(body),
                signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            });
        } catch {
            throw new RoutingUnavailableError();
        }

        const payload: unknown = await response.json().catch(() => null);

        if (!response.ok) {
            const errorCode = ValhallaErrorSchema.safeParse(payload).data?.error_code;
            if (response.status === 400 && errorCode && NO_ROUTE_ERROR_CODES.includes(errorCode)) return null;
            throw new RoutingUnavailableError(`Valhalla answered ${response.status}`);
        }

        const parsed = ValhallaTripSchema.safeParse(payload);
        if (!parsed.success) throw new RoutingUnavailableError('Unexpected response from Valhalla');

        const { summary, legs } = parsed.data.trip;
        return {
            line: decodePolyline(legs[0].shape),
            distanceM: Math.round(summary.length * 1000),
            durationS: Math.round(summary.time),
        };
    }
}
