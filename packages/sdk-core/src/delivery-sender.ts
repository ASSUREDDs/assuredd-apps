import { MAX_TRACK_BATCH } from '@app/contracts';
import { z } from 'zod';

import type { ClientContext } from './client';
import { type DeliveryState, type TrackedVisit, withoutDelivered, withoutVisit, withVisit } from './delivery-state';
import { AssureddError, INVALID_RESPONSE, isNetworkError, isTransientError, UNAUTHORIZED } from './errors';
import type { HttpClient } from './http';
import { createSingleFlight } from './single-flight';

export const DELIVERY_REQUEST_TIMEOUT_MS = 10_000;

export interface DeliveryStateAccess {
    read(): Promise<DeliveryState>;
    change(update: (state: DeliveryState) => DeliveryState): Promise<DeliveryState>;
}

const VisitAnswerSchema = z.object({ id: z.string() });
const PointsAnswerSchema = z.object({ accepted: z.number() });

interface Step {
    path: string;
    body: unknown;
    schema: z.ZodType;
    idempotencyKey?: string;
    afterSent(visit: TrackedVisit): TrackedVisit;
}

function nextStep(visit: TrackedVisit): Step | null {
    const { id, destination, label, startedAt } = visit;
    if (!visit.isStartSent) {
        return {
            path: '/visits',
            body: { id, destination, label: label ?? undefined, startedAt },
            schema: VisitAnswerSchema,
            idempotencyKey: `visit-${id}`,
            afterSent: (current) => ({ ...current, isStartSent: true }),
        };
    }

    const [event] = visit.events;
    if (event) {
        return {
            path: `/visits/${id}/events`,
            body: { type: event.type, at: event.at },
            schema: VisitAnswerSchema,
            afterSent: (current) => ({
                ...current,
                events: current.events.filter((other) => other.type !== event.type || other.at !== event.at),
            }),
        };
    }

    const batch = visit.points.slice(0, MAX_TRACK_BATCH);
    const last = batch.at(-1);
    if (!last) return null;
    return {
        path: `/visits/${id}/points`,
        body: { points: batch.map(({ at, position, accuracyM }) => ({ at, position, accuracyM })) },
        schema: PointsAnswerSchema,
        idempotencyKey: `pts-${id}-${batch[0]!.at}-${batch.length}`,
        afterSent: (current) => ({ ...current, points: current.points.filter((point) => point.at > last.at) }),
    };
}

type Outcome = 'sent' | 'refused' | 'failed' | 'unreachable';

function outcomeOf(error: unknown): Outcome {
    if (!(error instanceof AssureddError) || isNetworkError(error)) return 'unreachable';
    if (error.status === 401 || error.status === 429 || error.code === UNAUTHORIZED) return 'unreachable';
    return isTransientError(error) || error.code === INVALID_RESPONSE ? 'failed' : 'refused';
}

export function createDeliverySender(
    context: ClientContext,
    http: HttpClient,
    { read, change }: DeliveryStateAccess,
    onVisitRefused: () => void,
): () => Promise<void> {
    const { logger } = context;
    const timeoutMs = Math.min(DELIVERY_REQUEST_TIMEOUT_MS, context.requestTimeoutMs);

    const send = async ({ path, body, idempotencyKey, schema }: Step): Promise<Outcome> => {
        if (context.destroyed) return 'unreachable';
        try {
            await http.request({ method: 'POST', path, body, idempotencyKey, schema, timeoutMs });
            return 'sent';
        } catch (error) {
            const outcome = outcomeOf(error);
            if (outcome === 'refused') logger.warn(`The server refused delivery data (${path}) and it was dropped`, error);
            if (outcome === 'failed') logger.warn(`Sending delivery data (${path}) failed and will be retried`, error);
            return outcome;
        }
    };

    const sendVisit = async (id: string): Promise<Outcome> => {
        for (;;) {
            const visit = (await read()).visits[id];
            const step = visit && nextStep(visit);
            if (!step) return 'sent';

            const outcome = await send(step);
            if (outcome === 'failed' || outcome === 'unreachable') return outcome;
            if (outcome === 'refused' && !visit.isStartSent) {
                await change((state) => withoutVisit(state, id));
                onVisitRefused();
                return outcome;
            }
            await change((state) => (state.visits[id] ? withVisit(state, step.afterSent(state.visits[id])) : state));
        }
    };

    return createSingleFlight(async () => {
        let isComplete = true;
        for (const id of Object.keys((await read()).visits)) {
            const outcome = await sendVisit(id);
            if (outcome === 'unreachable') return false;
            if (outcome === 'failed') isComplete = false;
        }
        await change(withoutDelivered);
        return isComplete;
    });
}
