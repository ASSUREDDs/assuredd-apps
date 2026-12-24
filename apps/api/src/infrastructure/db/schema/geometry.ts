import { customType } from 'drizzle-orm/pg-core';

export const polygon4326 = customType<{ data: never }>({
    dataType: () => 'geometry(Polygon,4326)',
});

export const point4326 = customType<{ data: never }>({
    dataType: () => 'geometry(Point,4326)',
});
