import { z } from 'zod';

export type PhotonFeature = z.infer<typeof PhotonFeatureSchema>;

export const PhotonResponseSchema = z.object({ features: z.array(z.unknown()) });

export const PhotonFeatureSchema = z.object({
    geometry: z.object({
        coordinates: z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]).rest(z.number()),
    }),
    properties: z.object({
        osm_type: z.string().nullish(),
        osm_id: z.number().nullish(),
        name: z.string().nullish(),
        street: z.string().nullish(),
        housenumber: z.string().nullish(),
        city: z.string().nullish(),
        district: z.string().nullish(),
    }),
});
