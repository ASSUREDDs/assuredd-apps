export const UNSENT_DATA_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export function isTooOld(createdAt: string, now: Date): boolean {
    return now.getTime() - Date.parse(createdAt) > UNSENT_DATA_MAX_AGE_MS;
}
