import { ObstacleSchema } from '@app/contracts';
import { z } from 'zod';

export const KnownObstaclesSchema = z.record(z.string(), ObstacleSchema);
