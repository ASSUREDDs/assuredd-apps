import { z } from 'zod';

export const NoContentSchema = z.null().transform(() => undefined);
