import { z } from 'zod';

export const ValhallaTripSchema = z.object({
    trip: z.object({
        summary: z.object({ length: z.number(), time: z.number() }),
        legs: z.array(z.object({ shape: z.string() })).min(1),
    }),
});

export const ValhallaErrorSchema = z.object({ error_code: z.number().optional() });
