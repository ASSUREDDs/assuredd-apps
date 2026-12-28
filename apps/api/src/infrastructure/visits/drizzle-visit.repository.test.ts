import { beforeEach, expect, it } from 'vitest';

import type { VisitEventType } from '@domain/visits/visit.entity';
import { createFakeDb } from '@infrastructure/db/testing/fake-db';

import { DrizzleVisitRepository } from './drizzle-visit.repository';

const AT = new Date('2026-01-01T10:00:00.000Z');
const UNFINISHED = 'WHERE id = $::uuid AND tenant_id = $::uuid AND courier_id = $::uuid AND finished_at IS NULL';

let fake: ReturnType<typeof createFakeDb>;
let visits: DrizzleVisitRepository;

const firstSent = () => {
    const [{ text, values }] = fake.sent();
    return { text: text.replace(/\$\d+/g, '$'), values };
};

beforeEach(() => {
    fake = createFakeDb(2);
    visits = new DrizzleVisitRepository(fake.db);
});

it('cancels only the active visits that the server got before the given time, without a finish time', async () => {
    expect(await visits.cancelActiveCreatedBefore(AT)).toBe(2);

    expect(fake.sent()).toHaveLength(1);
    expect(firstSent()).toEqual({
        text: "UPDATE delivery_visits SET status = 'cancelled' WHERE status = 'active' AND created_at < $::timestamptz",
        values: [AT],
    });
});

it('cancels one unfinished visit without a finish time', async () => {
    await visits.cancelWithoutFinishTime('tenant', 'courier', 'visit');

    expect(firstSent()).toEqual({
        text: `UPDATE delivery_visits SET status = 'cancelled' ${UNFINISHED}`,
        values: ['visit', 'tenant', 'courier'],
    });
});

it.each<[VisitEventType, string, unknown[]]>([
    ['arrived_at_house', 'SET arrived_at = COALESCE(arrived_at, $::timestamptz)', [AT]],
    ['reached_door', "SET door_at = $::timestamptz, status = 'completed', finished_at = $::timestamptz", [AT, AT]],
    ['cancelled', "SET status = 'cancelled', finished_at = $::timestamptz", [AT]],
])('applies %s to every visit that has no finish time yet', async (type, changes, times) => {
    await visits.applyEvent('tenant', 'courier', 'visit', type, AT);

    expect(firstSent()).toEqual({
        text: `UPDATE delivery_visits ${changes} ${UNFINISHED}`,
        values: [...times, 'visit', 'tenant', 'courier'],
    });
});
