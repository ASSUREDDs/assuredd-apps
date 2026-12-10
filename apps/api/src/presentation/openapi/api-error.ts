import { createZodDto } from 'nestjs-zod';
import { ApiErrorResponseSchema } from '@app/contracts';
import { applyDecorators } from '@nestjs/common';
import { ApiBearerAuth, ApiDefaultResponse } from '@nestjs/swagger';

export class ApiErrorResponseDto extends createZodDto(ApiErrorResponseSchema) {}

/** Documents the shared error body for every endpoint of a controller. */
export const ApiErrors = (): ClassDecorator & MethodDecorator =>
    ApiDefaultResponse({ type: ApiErrorResponseDto, description: 'Any error: `{ code, message, issues? }`' });

/** For endpoints behind `JwtAuthGuard`. */
export const ApiAuth = (): ClassDecorator & MethodDecorator => applyDecorators(ApiBearerAuth());
