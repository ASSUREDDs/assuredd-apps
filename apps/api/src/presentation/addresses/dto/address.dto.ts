import { createZodDto } from 'nestjs-zod';
import { AddressListResponseSchema, SearchAddressesQuerySchema } from '@app/contracts';

export class SearchAddressesQueryDto extends createZodDto(SearchAddressesQuerySchema) {}
export class AddressListResponseDto extends createZodDto(AddressListResponseSchema) {}
