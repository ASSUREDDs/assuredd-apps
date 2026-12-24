import { chooseAddressPoint } from '@/shared/lib/address-point';
import { findUkrainianCity, suggestUkrainianStreets } from '@/shared/lib/address-suggest';
import { geocodeAddress, type Coordinates } from '@/shared/lib/geocode';

interface ResolveInput {
    street: string;
    houseNumber: string;
    city: string;
    pickedStreetPoint?: Coordinates;
}

async function findReferencePoint({ street, city, pickedStreetPoint }: ResolveInput): Promise<Coordinates | undefined> {
    if (pickedStreetPoint) return pickedStreetPoint;

    try {
        const cityCenter = await findUkrainianCity(city);
        const [best] = await suggestUkrainianStreets(street, cityCenter ?? undefined);
        return best ? { latitude: best.latitude, longitude: best.longitude } : undefined;
    } catch {
        return undefined;
    }
}

export async function resolveAddressPoint(input: ResolveInput): Promise<Coordinates | null> {
    const [geocoded, reference] = await Promise.all([
        geocodeAddress(`${input.street} ${input.houseNumber}, ${input.city}`).catch(() => null),
        findReferencePoint(input),
    ]);

    return chooseAddressPoint(geocoded, reference);
}
