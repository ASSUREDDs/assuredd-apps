import { z } from 'zod';

import { LineStringSchema, LngLatSchema } from './geo';
import { ObstacleKindSchema } from './obstacles';

export type RouteRequest = z.infer<typeof RouteRequestSchema>;
export type AvoidedObstacle = z.infer<typeof AvoidedObstacleSchema>;
export type RoutePlan = z.infer<typeof RoutePlanSchema>;
export type CheckRouteRequest = z.infer<typeof CheckRouteRequestSchema>;
export type RouteChangeReason = z.infer<typeof RouteChangeReasonSchema>;
export type CheckRouteResponse = z.infer<typeof CheckRouteResponseSchema>;

export const MAX_ROUTE_DISTANCE_M = 15_000;

export const RouteRequestSchema = z.object({
    from: LngLatSchema,
    to: LngLatSchema,
    useEntrance: z.boolean().default(true),
});

export const RouteDestinationSchema = z.object({
    point: LngLatSchema,
    source: z.enum(['address', 'entrance']),
    entranceId: z.uuid().nullable(),
});

export const AvoidedObstacleSchema = z.object({
    id: z.uuid(),
    kind: ObstacleKindSchema,
    comment: z.string().nullable(),
    center: LngLatSchema,
});

export const RoutePlanSchema = z.object({
    geometry: LineStringSchema,
    distanceM: z.number(),
    durationS: z.number(),
    destination: RouteDestinationSchema,
    avoided: z.array(AvoidedObstacleSchema),
    warnings: z.array(AvoidedObstacleSchema),
    version: z.string(),
});

export const CheckRouteRequestSchema = RouteRequestSchema.extend({
    known: z.object({
        version: z.string(),
        avoidedObstacleIds: z.array(z.uuid()).max(100),
    }),
});

export const RouteChangeReasonSchema = z.discriminatedUnion('type', [
    z.object({ type: z.literal('obstacle_added'), obstacle: AvoidedObstacleSchema }),
    z.object({ type: z.literal('obstacle_removed'), obstacleId: z.uuid() }),
    z.object({ type: z.literal('destination_changed') }),
]);

export const CheckRouteResponseSchema = z.discriminatedUnion('status', [
    z.object({ status: z.literal('unchanged') }),
    z.object({ status: z.literal('changed'), plan: RoutePlanSchema, reasons: z.array(RouteChangeReasonSchema) }),
]);

export const RouteErrorCode = {
    NotFound: 'ROUTE_NOT_FOUND',
    Blocked: 'ROUTE_BLOCKED',
    TooLong: 'ROUTE_TOO_LONG',
    Unavailable: 'ROUTING_UNAVAILABLE',
} as const;
