import type { VisitLimits } from '@domain/visits/visit-event';

export type VisitPolicy = VisitLimits;

export const VISIT_POLICY = Symbol('VisitPolicy');
