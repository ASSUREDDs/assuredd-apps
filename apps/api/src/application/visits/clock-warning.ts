export function clockWarning(event: string, visitId: string, clockErrorMs: number): string {
    const seconds = Math.round(Math.abs(clockErrorMs) / 1000);
    const place = clockErrorMs > 0 ? 'in the future' : 'before the previous event of the visit';
    return `Wrong phone clock: ${event} of visit ${visitId} is ${seconds} s ${place}`;
}
