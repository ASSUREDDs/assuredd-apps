export interface ObstaclePolicy {
    incidentTtlMs: number;
    dismissThreshold: number;
    maxAreaM2: number;
}

export const OBSTACLE_POLICY = Symbol('ObstaclePolicy');
