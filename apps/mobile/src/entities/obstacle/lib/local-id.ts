export const LOCAL_ID_PREFIX = 'local:';

export const isLocalId = (id: string): boolean => id.startsWith(LOCAL_ID_PREFIX);

export const newLocalId = (idempotencyKey: string): string => `${LOCAL_ID_PREFIX}${idempotencyKey}`;
