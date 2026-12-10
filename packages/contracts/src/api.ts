import { z } from 'zod';

/**
 * Every public endpoint lives under this path. Changes inside `/v1` are additive only;
 * a breaking change gets a new version. `/health` stays outside for infrastructure checks.
 */
export const API_BASE_PATH = '/v1';

export const ApiErrorIssueSchema = z.object({
    /** Where the problem is, e.g. `["address", "city"]`. */
    path: z.array(z.union([z.string(), z.number()])),
    code: z.string(),
    message: z.string(),
});

/**
 * The body of every error response. `code` is stable and meant for programs;
 * `message` is for people and may change. `issues` is present for `VALIDATION_FAILED`.
 * Some codes add their own fields, e.g. `ROUTE_BLOCKED` carries `obstacleIds`.
 */
export const ApiErrorResponseSchema = z.looseObject({
    code: z.string(),
    message: z.string(),
    issues: z.array(ApiErrorIssueSchema).optional(),
});

export type ApiErrorIssue = z.infer<typeof ApiErrorIssueSchema>;
export type ApiErrorResponse = z.infer<typeof ApiErrorResponseSchema>;
