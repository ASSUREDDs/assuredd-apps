import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';
import { expect, it, vi } from 'vitest';

import * as schema from '@infrastructure/db/schema';

import { DrizzleRefreshTokenRepository } from './drizzle-refresh-token.repository';

type RunQuery = (query: { text: string }, values: unknown[]) => Promise<{ rows: unknown[]; rowCount: number }>;

it('deletes only the tokens that expired before the given time', async () => {
    const query = vi.fn<RunQuery>().mockResolvedValue({ rows: [], rowCount: 2 });
    const repository = new DrizzleRefreshTokenRepository(drizzle({ query } as unknown as Pool, { schema }));
    const now = new Date('2026-01-01T10:00:00.000Z');

    expect(await repository.deleteExpired(now)).toBe(2);
    expect(query).toHaveBeenCalledOnce();
    const [{ text }, values] = query.mock.calls[0];
    expect(text).toBe('delete from "refresh_tokens" where "refresh_tokens"."expires_at" < $1');
    expect(values).toEqual([now.toISOString()]);
});
