import { type FinishedVisitStatus, type Visit, VisitEventType, VisitStatus } from './visit.entity';

export interface VisitLimits {
    maxAgeMs: number;
    clockToleranceMs: number;
}

export type VisitEventDecision =
    | { action: 'apply'; at: Date }
    | { action: 'finish_without_time'; status: FinishedVisitStatus; clockErrorMs: number }
    | { action: 'ignore'; clockErrorMs: number };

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
        if (isArrival) return { action: 'ignore', clockErrorMs };
        const status = type === VisitEventType.ReachedDoor ? VisitStatus.Completed : VisitStatus.Cancelled;
        return { action: 'finish_without_time', status, clockErrorMs };
    }

    const isForgotten = !isArrival && at.getTime() - visit.startedAt.getTime() > limits.maxAgeMs;
    if (isForgotten) return { action: 'finish_without_time', status: VisitStatus.Cancelled, clockErrorMs };
    return { action: 'apply', at: at < earliest ? earliest : at };
}
