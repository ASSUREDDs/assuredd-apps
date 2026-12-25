import type { AddressSearchUnavailableError } from '@domain/addresses/domain-error';
import type { LngLat } from '@domain/shared/geo';
import type { Result } from '@domain/shared/result';

export interface AddressSuggestion {
    id: string;
    label: string;
    street: string | null;
    houseNumber: string | null;
    city: string | null;
    point: LngLat;
}

export interface Geocoder {
    search(query: string, near?: LngLat): Promise<Result<AddressSuggestion[], AddressSearchUnavailableError>>;
}

export const GEOCODER = Symbol('Geocoder');
