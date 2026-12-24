export function createIdempotencyKey(): string {
    const random = Array.from({ length: 3 }, () => Math.random().toString(36).slice(2, 10)).join('');
    return `${Date.now().toString(36)}-${random}`;
}
