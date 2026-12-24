import { type CreateEntranceRequest, type CreateObstacleRequest, ObstacleVoteSchema } from '@app/contracts';
import { z } from 'zod';

const queuedFields = { localId: z.string(), idempotencyKey: z.string(), createdAt: z.string() };
const requestBody = <T>() => z.custom<T>((value) => typeof value === 'object' && value !== null);

export const QueuedWritesSchema = z.array(
    z.discriminatedUnion('type', [
        z.object({ type: z.literal('create_obstacle'), input: requestBody<CreateObstacleRequest>(), ...queuedFields }),
        z.object({ type: z.literal('vote_obstacle'), obstacleId: z.string(), vote: ObstacleVoteSchema, ...queuedFields }),
        z.object({ type: z.literal('remove_obstacle'), obstacleId: z.string(), ...queuedFields }),
        z.object({ type: z.literal('create_entrance'), input: requestBody<CreateEntranceRequest>(), ...queuedFields }),
    ]),
);
