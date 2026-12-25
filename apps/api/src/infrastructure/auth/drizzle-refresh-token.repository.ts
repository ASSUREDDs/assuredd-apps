import { and, eq, inArray, isNull, lt, or } from 'drizzle-orm';
import { Inject, Injectable } from '@nestjs/common';

import type { RefreshToken } from '@domain/auth/refresh-token.entity';
import type { RefreshTokenRepository, TokenReplacement } from '@domain/auth/refresh-token.repository';
import { type Database, DB } from '@infrastructure/db';
import { refreshTokens, users } from '@infrastructure/db/schema';

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class DrizzleRefreshTokenRepository implements RefreshTokenRepository {
    constructor(@Inject(DB) private readonly db: Database) {}

    async save(token: RefreshToken): Promise<void> {
        await this.db.insert(refreshTokens).values(token);
    }

    async findById(id: string): Promise<RefreshToken | null> {
        if (!UUID_PATTERN.test(id)) return null;

        const [row] = await this.db.select().from(refreshTokens).where(eq(refreshTokens.id, id)).limit(1);
        return row ?? null;
    }

    async replace({ token, next, at }: TokenReplacement): Promise<boolean> {
        return this.withLockedUser(token.userId, async (tx) => {
            const ids = token.replacedByTokenId ? [token.id, token.replacedByTokenId] : [token.id];
            const rows = await tx.select().from(refreshTokens).where(inArray(refreshTokens.id, ids));

            const current = rows.find(({ id }) => id === token.id);
            if (!current || current.replacedByTokenId !== token.replacedByTokenId) return false;
            if ((current.revokedAt === null) !== (token.revokedAt === null)) return false;

            const lost = rows.find(({ id }) => id === token.replacedByTokenId);
            if (token.replacedByTokenId && lost?.revokedAt !== null) return false;

            await tx.insert(refreshTokens).values(next);
            await tx
                .update(refreshTokens)
                .set({ revokedAt: token.revokedAt ?? at, replacedByTokenId: next.id })
                .where(eq(refreshTokens.id, token.id));
            if (lost) await tx.update(refreshTokens).set({ revokedAt: at }).where(eq(refreshTokens.id, lost.id));
            return true;
        });
    }

    async closeSession({ id, userId }: RefreshToken, at: Date): Promise<void> {
        await this.withLockedUser(userId, async (tx) => {
            const replacement = tx
                .select({ id: refreshTokens.replacedByTokenId })
                .from(refreshTokens)
                .where(eq(refreshTokens.id, id));
            await tx
                .update(refreshTokens)
                .set({ revokedAt: at, replacedByTokenId: null })
                .where(or(eq(refreshTokens.id, id), inArray(refreshTokens.id, replacement)));
        });
    }

    async revokeAllForUser(userId: string, at: Date): Promise<void> {
        await this.withLockedUser(userId, async (tx) => {
            await tx
                .update(refreshTokens)
                .set({ revokedAt: at })
                .where(and(eq(refreshTokens.userId, userId), isNull(refreshTokens.revokedAt)));
        });
    }

    async deleteExpired(now: Date): Promise<number> {
        const result = await this.db.delete(refreshTokens).where(lt(refreshTokens.expiresAt, now));
        return result.rowCount ?? 0;
    }

    private withLockedUser<T>(userId: string, run: (tx: Transaction) => Promise<T>): Promise<T> {
        return this.db.transaction(async (tx) => {
            await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
            return run(tx);
        });
    }
}
