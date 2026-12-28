import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';
import { vi } from 'vitest';

import * as schema from '../schema';

type RunQuery = (query: { text: string }, values: unknown[]) => Promise<{ rows: unknown[]; rowCount: number }>;

export function createFakeDb(rowCount: number) {
    const query = vi.fn<RunQuery>().mockResolvedValue({ rows: [], rowCount });
    return {
        db: drizzle({ query } as unknown as Pool, { schema }),
        sent: () => query.mock.calls.map(([{ text }, values]) => ({ text: text.replace(/\s+/g, ' ').trim(), values })),
    };
}
