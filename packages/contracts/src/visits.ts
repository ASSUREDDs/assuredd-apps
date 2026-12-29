import { z } from 'zod';

import { LngLatSchema } from './geo';

export type VisitStatus = z.infer<typeof VisitStatusSchema>;
export type StartVisitRequest = z.infer<typeof StartVisitRequestSchema>;
export type Visit = z.infer<typeof VisitSchema>;
export type VisitEventType = z.infer<typeof VisitEventTypeSchema>;
export type VisitEventRequest = z.infer<typeof VisitEventRequestSchema>;
export type TrackPoint = z.infer<typeof TrackPointSchema>;
export type TrackBatchRequest = z.infer<typeof TrackBatchRequestSchema>;
export type TrackBatchResponse = z.infer<typeof TrackBatchResponseSchema>;

export const TRACK_RADIUS_M = 300;
export const MAX_TRACK_BATCH = 200;
export const FUTURE_TOLERANCE_MS = 5 * 60 * 1000;
export const MAX_DELIVERY_AGE_MS = 12 * 60 * 60 * 1000;

export const VisitStatusSchema = z.enum(['active', 'completed', 'cancelled']);

export const StartVisitRequestSchema = z.object({
    id: z.uuid(),
    destination: LngLatSchema,
    label: z.string().trim().max(160).optional(),
    startedAt: z.iso.datetime(),
});

export const VisitSchema = z.object({
    id: z.uuid(),
    destination: LngLatSchema,
    label: z.string().nullable(),
    status: VisitStatusSchema,
    startedAt: z.string(),
    arrivedAt: z.string().nullable(),
    doorAt: z.string().nullable(),
    finishedAt: z.string().nullable(),
    pointCount: z.number().int(),
});

export const VisitEventTypeSchema = z.enum(['arrived_at_house', 'reached_door', 'cancelled']);

export const VisitEventRequestSchema = z.object({
    type: VisitEventTypeSchema,
    at: z.iso.datetime(),
});

export const TrackPointSchema = z.object({
    at: z.iso.datetime(),
    position: LngLatSchema,
    accuracyM: z.number().min(0).max(10_000).nullable().optional(),
});

export const TrackBatchRequestSchema = z.object({
    points: z.array(TrackPointSchema).min(1).max(MAX_TRACK_BATCH),
});

export const TrackBatchResponseSchema = z.object({
    accepted: z.number().int(),
    ignored: z.number().int(),
});
