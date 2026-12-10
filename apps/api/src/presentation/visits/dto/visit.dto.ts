import { createZodDto } from 'nestjs-zod';
import {
    StartVisitRequestSchema,
    TrackBatchRequestSchema,
    TrackBatchResponseSchema,
    VisitEventRequestSchema,
    VisitSchema,
} from '@app/contracts';

export class StartVisitDto extends createZodDto(StartVisitRequestSchema) {}
export class VisitEventDto extends createZodDto(VisitEventRequestSchema) {}
export class TrackBatchDto extends createZodDto(TrackBatchRequestSchema) {}
export class VisitDto extends createZodDto(VisitSchema) {}
export class TrackBatchResponseDto extends createZodDto(TrackBatchResponseSchema) {}
