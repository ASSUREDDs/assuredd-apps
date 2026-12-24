import { z } from 'zod';

export const KEY_PATTERN = /^[A-Za-z0-9_-]+$/;

export const StoredKeysSchema = z.array(z.string().regex(KEY_PATTERN));
