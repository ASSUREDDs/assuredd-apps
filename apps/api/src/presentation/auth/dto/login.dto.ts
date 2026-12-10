import { createZodDto } from 'nestjs-zod';
import { LoginRequestSchema, LoginResponseSchema } from '@app/contracts';

export class LoginDto extends createZodDto(LoginRequestSchema) {}
export class LoginResponseDto extends createZodDto(LoginResponseSchema) {}
