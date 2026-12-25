import type { CreateObstacleRequest, Obstacle } from '@app/contracts';

export const OBSTACLE: Obstacle = {
    id: '0b0e6f5e-2f3c-4f43-8d57-0a0d3c8f1a01',
    kind: 'incident',
    status: 'active',
    center: [24.03, 49.84],
    radiusM: 10,
    geometry: { type: 'Polygon', coordinates: [[[24.03, 49.84], [24.031, 49.84], [24.031, 49.841], [24.03, 49.84]]] },
    comment: null,
    createdBy: '3f0f6a53-9a2e-4c0b-8f43-0d0d4a1f2b11',
    createdAt: '2026-01-01T10:00:00.000Z',
    expiresAt: '2026-01-02T10:00:00.000Z',
    confirmations: { stillRelevant: 1, noLongerRelevant: 0 },
    myVote: 'still_relevant',
};

export const OBSTACLE_INPUT: CreateObstacleRequest = { kind: 'incident', shape: { type: 'circle', center: [24.03, 49.84], radiusM: 10 } };
