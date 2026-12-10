import { createZodDto } from 'nestjs-zod';
import { CheckRouteRequestSchema, CheckRouteResponseSchema, RoutePlanSchema, RouteRequestSchema } from '@app/contracts';

export class RouteRequestDto extends createZodDto(RouteRequestSchema) {}
export class CheckRouteRequestDto extends createZodDto(CheckRouteRequestSchema) {}
export class RoutePlanDto extends createZodDto(RoutePlanSchema) {}
/** The schema is a union, which a class cannot extend. The name is what the OpenAPI spec calls it. */
export const CheckRouteResponseDto = createZodDto(CheckRouteResponseSchema);
Object.defineProperty(CheckRouteResponseDto, 'name', { value: 'CheckRouteResponseDto' });
