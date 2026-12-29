import { type FinishedVisitStatus, type Visit, VisitEventType, VisitStatus } from './visit.entity';

export interface VisitLimits {
    maxAgeMs: number;
    clockToleranceMs: number;
}

export type VisitEventDecision =
    | { action: typeof VisitEventAction.Apply; at: Date }
    | { action: typeof VisitEventAction.FinishWithoutTime; status: FinishedVisitStatus; clockErrorMs: number }
    | { action: typeof VisitEventAction.Ignore; clockErrorMs: number };

export const VisitEventAction = {
    Apply: 'apply',
    FinishWithoutTime: 'finish_without_time',
    Ignore: 'ignore',
} as const;

export function futureErrorMs(at: Date, now: Date, toleranceMs: number): number {
    const aheadMs = at.getTime() - now.getTime();
    return aheadMs > toleranceMs ? aheadMs : 0;
}

function pastErrorMs(at: Date, earliest: Date, toleranceMs: number): number {
    const lateMs = at.getTime() - earliest.getTime();
    return lateMs < -toleranceMs ? lateMs : 0;
}

export function decideVisitEvent(visit: Visit, type: VisitEventType, at: Date, now: Date, limits: VisitLimits): VisitEventDecision {
    const isArrival = type === VisitEventType.ArrivedAtHouse;
    const earliest = isArrival ? visit.startedAt : (visit.arrivedAt ?? visit.startedAt);
    const clockErrorMs = futureErrorMs(at, now, limits.clockToleranceMs) || pastErrorMs(at, earliest, limits.clockToleranceMs);

    if (clockErrorMs !== 0) {
        if (isArrival) return { action: VisitEventAction.Ignore, clockErrorMs };
        const status = type === VisitEventType.ReachedDoor ? VisitStatus.Completed : VisitStatus.Cancelled;
        return { action: VisitEventAction.FinishWithoutTime, status, clockErrorMs };
    }

    const isForgotten = !isArrival && at.getTime() - visit.startedAt.getTime() > limits.maxAgeMs;
    if (isForgotten) return { action: VisitEventAction.FinishWithoutTime, status: VisitStatus.Cancelled, clockErrorMs };
    return { action: VisitEventAction.Apply, at: at < earliest ? earliest : at };
}
