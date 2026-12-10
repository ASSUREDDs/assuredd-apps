import { createZodDto } from 'nestjs-zod';
import { CheckRouteRequestSchema, CheckRouteResponseSchema, RoutePlanSchema, RouteRequestSchema } from '@app/contracts';

export class RouteRequestDto extends createZodDto(RouteRequestSchema) {}
export class CheckRouteRequestDto extends createZodDto(CheckRouteRequestSchema) {}
export class RoutePlanDto extends createZodDto(RoutePlanSchema) {}
export const CheckRouteResponseDto = createZodDto(CheckRouteResponseSchema);
Object.defineProperty(CheckRouteResponseDto, 'name', { value: 'CheckRouteResponseDto' });
