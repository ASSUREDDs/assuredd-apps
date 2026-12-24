import { z } from 'zod';

export type GeocodeFeature = z.infer<typeof GeocodeResponseSchema>['features'][number];

export const GeocodeResponseSchema = z.object({
    features: z.array(
        z.object({
            properties: z.object({
                mapbox_id: z.string(),
                name: z.string(),
                place_formatted: z.string().optional(),
                coordinates: z.object({ latitude: z.number(), longitude: z.number() }),
                context: z.object({ place: z.object({ name: z.string() }).optional() }).optional(),
            }),
        }),
    ),
});
