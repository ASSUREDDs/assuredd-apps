export interface FakeClock {
    now(): Date;
    set(time: Date | string | number): void;
    advance(ms: number): void;
}

export function createFakeClock(start: Date | string | number = '2026-01-01T00:00:00.000Z'): FakeClock {
    let current = new Date(start).getTime();
    return {
        now: () => new Date(current),
        set: (time) => {
            current = new Date(time).getTime();
        },
        advance: (ms) => {
            current += ms;
        },
    };
}
