import { createZodDto } from 'nestjs-zod';
import {
    CreateObstacleRequestSchema,
    ObstacleListResponseSchema,
    ObstacleSchema,
    SearchObstaclesQuerySchema,
    VoteObstacleRequestSchema,
} from '@app/contracts';

export class CreateObstacleDto extends createZodDto(CreateObstacleRequestSchema) {}
export class VoteObstacleDto extends createZodDto(VoteObstacleRequestSchema) {}
export class SearchObstaclesQueryDto extends createZodDto(SearchObstaclesQuerySchema) {}
export class ObstacleDto extends createZodDto(ObstacleSchema) {}
export class ObstacleListResponseDto extends createZodDto(ObstacleListResponseSchema) {}
