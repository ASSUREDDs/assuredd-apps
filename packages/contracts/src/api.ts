import { z } from 'zod';

export const API_BASE_PATH = '/v1';

export const ApiErrorIssueSchema = z.object({
    path: z.array(z.union([z.string(), z.number()])),
    code: z.string(),
    message: z.string(),
});

export const ApiErrorResponseSchema = z.looseObject({
    code: z.string(),
    message: z.string(),
    issues: z.array(ApiErrorIssueSchema).optional(),
});

export type ApiErrorIssue = z.infer<typeof ApiErrorIssueSchema>;
export type ApiErrorResponse = z.infer<typeof ApiErrorResponseSchema>;
