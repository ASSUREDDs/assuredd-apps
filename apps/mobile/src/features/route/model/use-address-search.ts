import type { AddressSuggestion } from '@app/contracts';
import { useQuery } from '@tanstack/react-query';

import type { LngLat } from '@/shared/lib/geo';
import { useDebouncedValue } from '@/shared/lib/use-debounced-value';

import { searchAddresses } from '../api/address.api';

interface AddressSearch {
    results: AddressSuggestion[];
    isLoading: boolean;
    isEmpty: boolean;
    error: Error | null;
    refetch: () => void;
}

const MIN_QUERY_LENGTH = 3;
const MAX_QUERY_LENGTH = 120;
const DEBOUNCE_MS = 350;
const STALE_MS = 5 * 60 * 1000;
const NEAR_DECIMALS = 3;

function toArea([lng, lat]: LngLat): LngLat {
    return [Number(lng.toFixed(NEAR_DECIMALS)), Number(lat.toFixed(NEAR_DECIMALS))];
}

export function useAddressSearch(query: string, near: LngLat | null): AddressSearch {
    const trimmed = query.trim().slice(0, MAX_QUERY_LENGTH);
    const debounced = useDebouncedValue(trimmed, DEBOUNCE_MS);
    const area = near ? toArea(near) : null;

    const { data, error, isFetching, refetch } = useQuery<AddressSuggestion[]>({
        queryKey: ['address-search', debounced, area?.[0], area?.[1]],
        queryFn: ({ signal }) => searchAddresses(debounced, area, signal),
        enabled: debounced.length >= MIN_QUERY_LENGTH,
        staleTime: STALE_MS,
        retry: false,
    });

    const isCurrent = debounced === trimmed;

    return {
        results: data ?? [],
        isLoading: isFetching,
        isEmpty: isCurrent && data?.length === 0,
        error: isCurrent && !data ? error : null,
        refetch: () => void refetch(),
    };
}
