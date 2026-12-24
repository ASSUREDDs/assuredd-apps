import type { LngLat, Polygon } from '@app/contracts';

const EARTH_RADIUS_M = 6_371_000;
const CIRCLE_STEPS = 48;
const RADIANS = Math.PI / 180;

export function distanceM(a: LngLat, b: LngLat): number {
    const dLat = (b[1] - a[1]) * RADIANS;
    const dLng = (b[0] - a[0]) * RADIANS;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * RADIANS) * Math.cos(b[1] * RADIANS) * Math.sin(dLng / 2) ** 2;
    return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h));
}

export function circlePolygon(center: LngLat, radiusM: number): Polygon {
    const [lng, lat] = center;
    const dLat = radiusM / EARTH_RADIUS_M / RADIANS;
    const dLng = dLat / Math.cos(lat * RADIANS);
    const ring = Array.from({ length: CIRCLE_STEPS }, (_, step): LngLat => {
        const angle = (2 * Math.PI * step) / CIRCLE_STEPS;
        return [lng + dLng * Math.cos(angle), lat + dLat * Math.sin(angle)];
    });
    return { type: 'Polygon', coordinates: [[...ring, ring[0]!]] };
}
