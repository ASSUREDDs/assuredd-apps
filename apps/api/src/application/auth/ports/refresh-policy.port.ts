export interface RefreshPolicy {
    pauseMs: number;
    repeatMs: number;
}

export const REFRESH_POLICY = Symbol('RefreshPolicy');
