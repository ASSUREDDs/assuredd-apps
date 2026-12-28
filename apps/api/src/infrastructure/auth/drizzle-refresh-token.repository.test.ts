import { expect, it } from 'vitest';

import { createFakeDb } from '@infrastructure/db/testing/fake-db';

import { DrizzleRefreshTokenRepository } from './drizzle-refresh-token.repository';

it('deletes only the tokens that expired before the given time', async () => {
    const { db, sent } = createFakeDb(2);
    const now = new Date('2026-01-01T10:00:00.000Z');

    expect(await new DrizzleRefreshTokenRepository(db).deleteExpired(now)).toBe(2);
    expect(sent()).toEqual([
        { text: 'delete from "refresh_tokens" where "refresh_tokens"."expires_at" < $1', values: [now.toISOString()] },
    ]);
});
