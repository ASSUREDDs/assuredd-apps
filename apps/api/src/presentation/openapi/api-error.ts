import { createZodDto } from 'nestjs-zod';
import { ApiErrorResponseSchema } from '@app/contracts';
import { applyDecorators } from '@nestjs/common';
import { ApiBearerAuth, ApiDefaultResponse } from '@nestjs/swagger';

export class ApiErrorResponseDto extends createZodDto(ApiErrorResponseSchema) {}

export const ApiErrors = (): ClassDecorator & MethodDecorator =>
    ApiDefaultResponse({ type: ApiErrorResponseDto, description: 'Any error: `{ code, message, issues? }`' });

export const ApiAuth = (): ClassDecorator & MethodDecorator => applyDecorators(ApiBearerAuth());
