import { MAX_TRACK_BATCH } from '@app/contracts';
import type { z } from 'zod';

import type { ClientContext } from './client';
import { type DeliveryState, PointsAnswerSchema, type TrackedPoint, type TrackedVisit, VisitAnswerSchema } from './delivery-schemas';
import { withoutDelivered, withoutVisit, withVisit } from './delivery-state';
import { AssureddError, INVALID_RESPONSE, isNetworkError, isTransientError, UNAUTHORIZED } from './errors';
import type { HttpClient } from './http';
import type { PointChunks } from './point-chunks';
import { createSingleFlight } from './single-flight';

export interface DeliveryStateAccess {
    read(): Promise<DeliveryState>;
    change(update: (state: DeliveryState) => DeliveryState): Promise<DeliveryState>;
}

export interface DeliverySenderEvents {
    sent(): void;
    refused(error: AssureddError): void;
    visitDropped(): void;
}

interface StepRequest {
    path: string;
    body: unknown;
    schema: z.ZodType;
    idempotencyKey?: string;
}

interface Step {
    request: StepRequest | null;
    afterSent(visit: TrackedVisit): TrackedVisit;
    cleanup?: () => Promise<void>;
}

type Outcome = 'sent' | 'refused' | 'failed' | 'unreachable';

export const DELIVERY_REQUEST_TIMEOUT_MS = 10_000;

function pointsRequest(id: string, points: TrackedPoint[]): StepRequest | null {
    const [first] = points;
    if (!first) return null;
    return {
        path: `/visits/${id}/points`,
        body: { points: points.map(({ at, position, accuracyM }) => ({ at, position, accuracyM })) },
        schema: PointsAnswerSchema,
        idempotencyKey: `pts-${id}-${first.at}-${points.length}`,
    };
}

async function nextStep(visit: TrackedVisit, chunks: PointChunks): Promise<Step | null> {
    const { id, destination, label, startedAt } = visit;
    if (!visit.isStartSent) {
        return {
            request: {
                path: '/visits',
                body: { id, destination, label: label ?? undefined, startedAt },
                schema: VisitAnswerSchema,
                idempotencyKey: `visit-${id}`,
            },
            afterSent: (current) => ({ ...current, isStartSent: true }),
        };
    }

    const [event] = visit.events;
    if (event) {
        return {
            request: { path: `/visits/${id}/events`, body: { type: event.type, at: event.at }, schema: VisitAnswerSchema },
            afterSent: (current) => ({
                ...current,
                events: current.events.filter((other) => other.type !== event.type || other.at !== event.at),
            }),
        };
    }

    const [chunk] = visit.chunks;
    if (chunk) {
        return {
            request: pointsRequest(id, await chunks.read(chunk)),
            afterSent: (current) => ({ ...current, chunks: current.chunks.filter(({ key }) => key !== chunk.key) }),
            cleanup: () => chunks.remove(chunk),
        };
    }

    const batch = visit.points.slice(0, MAX_TRACK_BATCH);
    const last = batch.at(-1);
    if (!last) return null;
    return {
        request: pointsRequest(id, batch),
        afterSent: (current) => ({ ...current, points: current.points.filter((point) => point.at > last.at) }),
    };
}

function outcomeOf(error: unknown): Outcome {
    if (!(error instanceof AssureddError) || isNetworkError(error)) return 'unreachable';
    if (error.status === 401 || error.status === 429 || error.code === UNAUTHORIZED) return 'unreachable';
    return isTransientError(error) || error.code === INVALID_RESPONSE ? 'failed' : 'refused';
}

export function createDeliverySender(
    context: ClientContext,
    http: HttpClient,
    { read, change }: DeliveryStateAccess,
    chunks: PointChunks,
    events: DeliverySenderEvents,
): () => Promise<void> {
    const { logger } = context;
    const timeoutMs = Math.min(DELIVERY_REQUEST_TIMEOUT_MS, context.requestTimeoutMs);

    const send = async ({ path, body, idempotencyKey, schema }: StepRequest): Promise<Outcome> => {
        if (context.destroyed) return 'unreachable';
        try {
            await http.request({ method: 'POST', path, body, idempotencyKey, schema, timeoutMs, isQueued: true });
            return 'sent';
        } catch (error) {
            const outcome = outcomeOf(error);
            if (outcome === 'refused') {
                logger.warn(`The server refused delivery data (${path}) and it was dropped`, error);
                events.refused(error as AssureddError);
            }
            if (outcome === 'failed') logger.warn(`Sending delivery data (${path}) failed and will be retried`, error);
            return outcome;
        }
    };

    const sendVisit = async (id: string, session: AbortSignal): Promise<Outcome> => {
        for (;;) {
            const visit = (await read()).visits[id];
            const step = visit && (await nextStep(visit, chunks));
            if (session.aborted) return 'unreachable';
            if (!step) return 'sent';

            const outcome = step.request ? await send(step.request) : 'sent';
            if (outcome === 'failed' || outcome === 'unreachable') return outcome;
            if (outcome === 'refused' && !visit.isStartSent) {
                for (const chunk of (await read()).visits[id]?.chunks ?? []) await chunks.remove(chunk);
                await change((state) => withoutVisit(state, id));
                events.visitDropped();
                return outcome;
            }
            if (step.request && outcome === 'sent' && !session.aborted) events.sent();
            await step.cleanup?.();
            await change((state) => (state.visits[id] ? withVisit(state, step.afterSent(state.visits[id])) : state));
        }
    };

    return createSingleFlight(async () => {
        const { session } = context.storage;
        let isComplete = true;
        for (const id of Object.keys((await read()).visits)) {
            const outcome = await sendVisit(id, session);
            if (outcome === 'unreachable') return false;
            if (outcome === 'failed') isComplete = false;
        }
        await change(withoutDelivered);
        return isComplete;
    });
}
