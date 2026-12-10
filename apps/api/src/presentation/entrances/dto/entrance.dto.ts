import { createZodDto } from 'nestjs-zod';
import {
    CreateEntranceRequestSchema,
    EntranceListResponseSchema,
    EntranceSchema,
    SearchEntrancesQuerySchema,
} from '@app/contracts';

export class CreateEntranceDto extends createZodDto(CreateEntranceRequestSchema) {}
export class SearchEntrancesQueryDto extends createZodDto(SearchEntrancesQuerySchema) {}
export class EntranceDto extends createZodDto(EntranceSchema) {}
export class EntranceListResponseDto extends createZodDto(EntranceListResponseSchema) {}
