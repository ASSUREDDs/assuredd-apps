import type { FinishedVisitStatus, NewVisit, TrackPoint, Visit, VisitEventType } from './visit.entity';

export interface VisitRepository {
    create(visit: NewVisit): Promise<'created' | 'exists' | 'taken'>;
    find(tenantId: string, courierId: string, id: string): Promise<Visit | null>;
    applyEvent(tenantId: string, courierId: string, id: string, type: VisitEventType, at: Date): Promise<Visit | null>;
    addPoints(tenantId: string, courierId: string, visitId: string, points: TrackPoint[]): Promise<number>;
    finishWithoutTime(tenantId: string, courierId: string, id: string, status: FinishedVisitStatus): Promise<Visit | null>;
    cancelActiveCreatedBefore(before: Date): Promise<number>;
    purgePointsBefore(before: Date): Promise<number>;
}

export const VISIT_REPOSITORY = Symbol('VisitRepository');
