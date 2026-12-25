import { Inject, Injectable } from '@nestjs/common';

import type { AddressSearchUnavailableError } from '@domain/addresses/domain-error';
import type { LngLat } from '@domain/shared/geo';
import type { Result } from '@domain/shared/result';

import { type AddressSuggestion, GEOCODER, type Geocoder } from './ports/geocoder.port';

@Injectable()
export class SearchAddressesUseCase {
    constructor(@Inject(GEOCODER) private readonly geocoder: Geocoder) {}

    execute(query: string, near?: LngLat): Promise<Result<AddressSuggestion[], AddressSearchUnavailableError>> {
        return this.geocoder.search(query, near);
    }
}
