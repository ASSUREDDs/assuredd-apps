import type { City } from './city-search';

type CityRow = [string, string | null, string, string, number, number, number];

export function loadUkrainianCities(): City[] {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const rows = require('../data/ukraine-cities.json') as CityRow[];

    return rows.map(([name, region, ru, en, population, latitude, longitude], index) => ({
        id: String(index),
        name,
        region,
        population,
        latitude,
        longitude,
        aliases: [ru, en].filter((alias) => alias && alias !== name),
    }));
}
