import { createZodDto } from 'nestjs-zod';
import { RegisterRequestSchema, RegisterResponseSchema, UserSchema } from '@app/contracts';

export class RegisterDto extends createZodDto(RegisterRequestSchema) {}
export class RegisterResponseDto extends createZodDto(RegisterResponseSchema) {}
export class UserDto extends createZodDto(UserSchema) {}
