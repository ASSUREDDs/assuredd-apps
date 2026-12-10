import { createZodDto } from 'nestjs-zod';
import { RefreshRequestSchema, RefreshResponseSchema } from '@app/contracts';

export class RefreshDto extends createZodDto(RefreshRequestSchema) {}
export class RefreshResponseDto extends createZodDto(RefreshResponseSchema) {}
