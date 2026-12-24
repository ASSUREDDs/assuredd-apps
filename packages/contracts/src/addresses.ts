import { z } from 'zod';

import { LngLatSchema } from './geo';

export type SearchAddressesQuery = z.infer<typeof SearchAddressesQuerySchema>;
export type AddressSuggestion = z.infer<typeof AddressSuggestionSchema>;
export type AddressListResponse = z.infer<typeof AddressListResponseSchema>;

export const SearchAddressesQuerySchema = z.object({
    q: z.string().trim().min(2).max(120),
    lng: z.coerce.number().min(-180).max(180).optional(),
    lat: z.coerce.number().min(-90).max(90).optional(),
});

export const AddressSuggestionSchema = z.object({
    id: z.string(),
    label: z.string(),
    street: z.string().nullable(),
    houseNumber: z.string().nullable(),
    city: z.string().nullable(),
    point: LngLatSchema,
});

export const AddressListResponseSchema = z.object({ items: z.array(AddressSuggestionSchema) });
