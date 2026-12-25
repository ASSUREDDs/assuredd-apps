import { MAX_TRACK_BATCH } from '@app/contracts';

import { getSessionUserId } from '@/entities/session/session.store';
import { ApiError, isTransientError } from '@/shared/api/errors';
import { rememberSession } from '@/shared/api/token-storage';

import { sendTrackPoints, sendVisitEvent, startVisit } from '../api/visit.api';
import { batchKey, takeBatch } from '../lib/tracking-logic';
import { deleteOldVisits } from './old-visits';
import { getState, updateState, updateVisit, visitsOf, withoutDelivered } from './tracking-state';

let current: Promise<void> | null = null;
let runAgain = false;

function shouldRetryLater(error: unknown): boolean {
    return isTransientError(error) || (error instanceof ApiError && error.status === 401);
}

export function syncTracking(): Promise<void> {
    if (current) {
        runAgain = true;
        return current;
    }

    current = (async () => {
        try {
            do {
                runAgain = false;
                const completed = await syncOnce();
                if (!completed) return;
            } while (runAgain);
        } finally {
            current = null;
        }
    })();
    return current;
}

async function syncOnce(): Promise<boolean> {
    await deleteOldVisits();
    const isSameSession = rememberSession();
    const userId = await getSessionUserId();
    if (!userId) return false;

    for (const visit of visitsOf(await getState(), userId)) {
        if (!(await syncVisit(visit.visitId, isSameSession))) return false;
    }

    await updateState(withoutDelivered);
    return true;
}

async function syncVisit(visitId: string, isSameSession: () => boolean): Promise<boolean> {
    const first = (await getState()).visits[visitId];
    if (!first) return true;
    if (!isSameSession()) return false;

    if (!first.startSent) {
        try {
            await startVisit(
                {
                    id: first.visitId,
                    destination: first.destination,
                    label: first.label ?? undefined,
                    startedAt: first.startedAt,
                },
                `visit-${first.visitId}`,
            );
            await updateVisit(visitId, (visit) => ({ ...visit, startSent: true }));
        } catch (error) {
            if (shouldRetryLater(error)) return false;
            await updateState((state) => {
                const rest = Object.fromEntries(Object.entries(state.visits).filter(([id]) => id !== visitId));
                return { ...state, visits: rest, currentId: state.currentId === visitId ? null : state.currentId };
            });
            return true;
        }
    }

    for (;;) {
        const visit = (await getState()).visits[visitId];
        const event = visit?.events[0];
        if (!visit || !event) break;
        if (!isSameSession()) return false;

        try {
            await sendVisitEvent(visitId, event);
        } catch (error) {
            if (shouldRetryLater(error)) return false;
        }
        await updateVisit(visitId, (v) => ({ ...v, events: v.events.slice(1) }));
    }

    for (;;) {
        const visit = (await getState()).visits[visitId];
        if (!visit || visit.points.length === 0) break;
        if (!isSameSession()) return false;

        const batch = takeBatch(visit.points, MAX_TRACK_BATCH);
        try {
            await sendTrackPoints(visitId, { points: batch }, batchKey(visitId, batch));
        } catch (error) {
            if (shouldRetryLater(error)) return false;
        }
        await updateVisit(visitId, (v) => ({ ...v, points: v.points.slice(batch.length) }));
    }

    return true;
}
