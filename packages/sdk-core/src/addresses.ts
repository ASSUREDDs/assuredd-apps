import { AddressListResponseSchema, type AddressSuggestion, type LngLat } from '@app/contracts';

import type { HttpClient } from './http';

export const MIN_ADDRESS_QUERY_LENGTH = 2;

export interface AddressesModule {
    search(query: string, options?: { near?: LngLat; signal?: AbortSignal }): Promise<AddressSuggestion[]>;
}

export function createAddressesModule(http: HttpClient): AddressesModule {
    return {
        async search(query, { near, signal } = {}) {
            const q = query.trim();
            if (q.length < MIN_ADDRESS_QUERY_LENGTH) return [];
            const { items } = await http.request({
                method: 'GET',
                path: '/addresses/search',
                query: { q, lng: near?.[0], lat: near?.[1] },
                schema: AddressListResponseSchema,
                signal,
            });
            return items;
        },
    };
}
