import { ZodValidationException } from 'nestjs-zod';
import type { ApiErrorIssue, ApiErrorResponse } from '@app/contracts';
import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';

interface HttpResponseLike {
    status(code: number): this;
    json(body: unknown): void;
}

/** Codes for errors that Nest or a guard raise without one of our own. */
const STATUS_CODES: Partial<Record<number, string>> = {
    400: 'BAD_REQUEST',
    401: 'UNAUTHORIZED',
    403: 'FORBIDDEN',
    404: 'NOT_FOUND',
    405: 'METHOD_NOT_ALLOWED',
    409: 'CONFLICT',
    413: 'PAYLOAD_TOO_LARGE',
    415: 'UNSUPPORTED_MEDIA_TYPE',
    422: 'UNPROCESSABLE_ENTITY',
    429: 'TOO_MANY_REQUESTS',
};

/** Every error leaves the API as `{ code, message, issues? }` (`ApiErrorResponse` in the contracts). */
@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
    private readonly logger = new Logger(GlobalExceptionFilter.name);

    catch(exception: unknown, host: ArgumentsHost): void {
        const response = host.switchToHttp().getResponse<HttpResponseLike>();

        if (exception instanceof HttpException) {
            const status = exception.getStatus();
            if (status >= 500) this.logger.error(exception.stack);
            response.status(status).json(toApiError(exception, status));
            return;
        }

        this.logger.error(exception instanceof Error ? exception.stack : exception);
        const body: ApiErrorResponse = { code: 'INTERNAL_ERROR', message: 'Unexpected error' };
        response.status(HttpStatus.INTERNAL_SERVER_ERROR).json(body);
    }
}

function toApiError(exception: HttpException, status: number): ApiErrorResponse {
    if (exception instanceof ZodValidationException) {
        return { code: 'VALIDATION_FAILED', message: 'Request validation failed', issues: toIssues(exception.getZodError()) };
    }

    const body = exception.getResponse();
    const message = readMessage(body) ?? exception.message;

    if (isRecord(body) && typeof body.code === 'string') {
        // Keep the fields a code adds to the contract, e.g. `obstacleIds` of ROUTE_BLOCKED.
        return { ...body, code: body.code, message };
    }
    return { code: STATUS_CODES[status] ?? (status >= 500 ? 'INTERNAL_ERROR' : `HTTP_${status}`), message };
}

function readMessage(body: unknown): string | undefined {
    if (typeof body === 'string') return body;
    if (!isRecord(body)) return undefined;
    if (typeof body.message === 'string') return body.message;
    if (Array.isArray(body.message)) return body.message.filter((m) => typeof m === 'string').join('; ');
    return undefined;
}

function toIssues(error: unknown): ApiErrorIssue[] {
    if (!isRecord(error) || !Array.isArray(error.issues)) return [];

    return error.issues.filter(isRecord).map((issue) => ({
        path: Array.isArray(issue.path)
            ? issue.path.map((key: unknown) => (typeof key === 'number' ? key : String(key)))
            : [],
        code: typeof issue.code === 'string' ? issue.code : 'invalid',
        message: typeof issue.message === 'string' ? issue.message : 'Invalid value',
    }));
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null;
}
