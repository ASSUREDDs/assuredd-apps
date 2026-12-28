export interface VisitPolicy {
    maxAgeMs: number;
}

export const VISIT_POLICY = Symbol('VisitPolicy');
