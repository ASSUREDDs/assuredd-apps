import type { AddressListResponse } from '@app/contracts';
import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';

import type { LngLat } from '@domain/shared/geo';
import { SearchAddressesUseCase } from '@application/addresses/search-addresses.usecase';

import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { ApiAuth, ApiErrors } from '../openapi/api-error';
import { DomainErrorHttpMapper } from '../shared/domain-error-http.mapper';
import { AddressListResponseDto, SearchAddressesQueryDto } from './dto/address.dto';

@ApiTags('addresses')
@ApiAuth()
@ApiErrors()
@Controller('addresses')
@UseGuards(JwtAuthGuard)
export class AddressesController {
    constructor(
        private readonly searchAddresses: SearchAddressesUseCase,
        private readonly errors: DomainErrorHttpMapper,
    ) {}

    @Get('search')
    @ApiOkResponse({ type: AddressListResponseDto })
    async search(@Query() query: SearchAddressesQueryDto): Promise<AddressListResponse> {
        const near: LngLat | undefined = query.lng !== undefined && query.lat !== undefined ? [query.lng, query.lat] : undefined;
        const result = await this.searchAddresses.execute(query.q, near);
        if (!result.ok) throw this.errors.toHttpException(result.error);

        return { items: result.value };
    }
}
