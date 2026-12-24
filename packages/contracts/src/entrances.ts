import { z } from 'zod';

import { LngLatSchema } from './geo';

export type CreateEntranceRequest = z.infer<typeof CreateEntranceRequestSchema>;
export type Entrance = z.infer<typeof EntranceSchema>;
export type EntranceListResponse = z.infer<typeof EntranceListResponseSchema>;
export type SearchEntrancesQuery = z.infer<typeof SearchEntrancesQuerySchema>;

export const MAX_ENTRANCE_SEARCH_RADIUS_M = 200;
export const DEFAULT_ENTRANCE_SEARCH_RADIUS_M = 30;

export const CreateEntranceRequestSchema = z.object({
    house: LngLatSchema,
    entrance: LngLatSchema,
    label: z.string().trim().max(120).optional(),
    comment: z.string().trim().max(500).optional(),
});

export const EntranceSchema = z.object({
    id: z.uuid(),
    house: LngLatSchema,
    entrance: LngLatSchema,
    label: z.string().nullable(),
    comment: z.string().nullable(),
    createdBy: z.uuid(),
    createdAt: z.string(),
});

export const EntranceListResponseSchema = z.object({ items: z.array(EntranceSchema) });

export const SearchEntrancesQuerySchema = z.object({
    lng: z.coerce.number().min(-180).max(180),
    lat: z.coerce.number().min(-90).max(90),
    radiusM: z.coerce.number().int().min(1).max(MAX_ENTRANCE_SEARCH_RADIUS_M).default(DEFAULT_ENTRANCE_SEARCH_RADIUS_M),
});
