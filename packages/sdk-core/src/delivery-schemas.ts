import { LngLatSchema, VisitEventTypeSchema, VisitStatusSchema } from '@app/contracts';
import { z } from 'zod';

export type TrackedPoint = z.infer<typeof PointSchema>;
export type PointChunk = z.infer<typeof PointChunkSchema>;
export type TrackedVisit = z.infer<typeof TrackedVisitSchema>;
export type DeliveryState = z.infer<typeof DeliveryStateSchema>;

const VisitEventSchema = z.object({ type: VisitEventTypeSchema, at: z.string() });

const PointSchema = z.object({ at: z.string(), position: LngLatSchema, accuracyM: z.number().nullable() });

export const PointsSchema = z.array(PointSchema);

const PointChunkSchema = z.object({ key: z.string(), count: z.number() });

const TrackedVisitSchema = z.object({
    id: z.string(),
    destination: LngLatSchema,
    label: z.string().nullable(),
    startedAt: z.string(),
    status: VisitStatusSchema,
    isStartSent: z.boolean(),
    arrivedAt: z.string().nullable(),
    doorAt: z.string().nullable(),
    finishedAt: z.string().nullable(),
    lastRecordedAt: z.string().nullable(),
    clockCheck: z.object({ newestAt: z.string(), lagMs: z.number() }).nullable(),
    events: z.array(VisitEventSchema),
    chunks: z.array(PointChunkSchema),
    points: PointsSchema,
});

export const DeliveryStateSchema = z.object({ currentId: z.string().nullable(), visits: z.record(z.string(), TrackedVisitSchema) });

export const VisitAnswerSchema = z.object({ id: z.string() });

export const PointsAnswerSchema = z.object({ accepted: z.number() });
