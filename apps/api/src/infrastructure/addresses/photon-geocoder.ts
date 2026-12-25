import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { AddressSearchUnavailableError } from '@domain/addresses/domain-error';
import type { LngLat } from '@domain/shared/geo';
import { err, ok, type Result } from '@domain/shared/result';
import type { AddressSuggestion, Geocoder } from '@application/addresses/ports/geocoder.port';
import type { Env } from '@infrastructure/config';

import { type PhotonFeature, PhotonFeatureSchema, PhotonResponseSchema } from './photon-geocoder.schema';

const REQUEST_TIMEOUT_MS = 5_000;
const LIMIT = 5;
const UKRAINE_BBOX = '21.9,44.2,40.3,52.4';

@Injectable()
export class PhotonGeocoder implements Geocoder {
    private readonly logger = new Logger(PhotonGeocoder.name);

    constructor(private readonly config: ConfigService<Env, true>) {}

    async search(query: string, near?: LngLat): Promise<Result<AddressSuggestion[], AddressSearchUnavailableError>> {
        let payload: unknown;
        try {
            const response = await fetch(this.buildUrl(query, near), {
                redirect: 'error',
                signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            });
            if (!response.ok) return this.unavailable(`status ${response.status}`);
            payload = await response.json();
        } catch (error) {
            return this.unavailable(String((error instanceof Error && error.cause) || error));
        }

        const answer = PhotonResponseSchema.safeParse(payload);
        if (!answer.success) return this.unavailable('unexpected answer format');

        const { features } = answer.data;
        const valid = features.flatMap((feature) => PhotonFeatureSchema.safeParse(feature).data ?? []);
        if (features.length > 0 && valid.length === 0) return this.unavailable('unexpected format of every result');
        if (valid.length < features.length) {
            this.logger.warn(`Skipped ${features.length - valid.length} of ${features.length} results: unexpected format`);
        }

        return ok(valid.flatMap((feature, index) => toSuggestion(feature, index) ?? []));
    }

    private buildUrl(query: string, near?: LngLat): URL {
        const url = new URL('/api/', this.config.get('GEOCODER_URL', { infer: true }));
        url.searchParams.set('q', query);
        url.searchParams.set('limit', String(LIMIT));
        url.searchParams.set('bbox', UKRAINE_BBOX);
        if (near) {
            url.searchParams.set('lon', String(near[0]));
            url.searchParams.set('lat', String(near[1]));
        }
        return url;
    }

    private unavailable(reason: string): Result<never, AddressSearchUnavailableError> {
        this.logger.warn(`Geocoder request failed: ${reason}`);
        return err(new AddressSearchUnavailableError());
    }
}

function toSuggestion({ geometry, properties: p }: PhotonFeature, index: number): AddressSuggestion | null {
    const street = p.street || p.name || null;
    const place = p.city || p.district;
    if (!street && !place) return null;

    const [lng, lat] = geometry.coordinates;
    const streetLine = [street, p.housenumber].filter(Boolean).join(' ');
    return {
        id: p.osm_type && p.osm_id ? `${p.osm_type}${p.osm_id}` : `${index}`,
        label: [streetLine, place].filter(Boolean).join(', '),
        street,
        houseNumber: p.housenumber ?? null,
        city: p.city ?? null,
        point: [lng, lat],
    };
}
