import { z } from 'zod';

export const PhotonResponseSchema = z.object({
    features: z.array(
        z.object({
            geometry: z.object({ coordinates: z.tuple([z.number(), z.number()]) }),
            properties: z.object({
                osm_type: z.string().optional(),
                osm_id: z.number().optional(),
                name: z.string().optional(),
                street: z.string().optional(),
                housenumber: z.string().optional(),
                city: z.string().optional(),
                district: z.string().optional(),
            }),
        }),
    ),
});
