import type { LoginResponse, RefreshResponse, RegisterResponse, User } from '@app/contracts';
import { Body, Controller, Get, HttpCode, HttpStatus, Post, UseGuards } from '@nestjs/common';
import { ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';

import { GetCurrentUserUseCase } from '@application/auth/get-current-user.usecase';
import { LoginUseCase } from '@application/auth/login.usecase';
import { LogoutUseCase } from '@application/auth/logout.usecase';
import type { AccessTokenPayload } from '@application/auth/ports/token.port';
import { RefreshUseCase } from '@application/auth/refresh.usecase';
import { RegisterUseCase } from '@application/auth/register.usecase';

import { ApiAuth, ApiErrors } from '../openapi/api-error';
import { DomainErrorHttpMapper } from '../shared/domain-error-http.mapper';
import { toAuthResponse, toUserResponse } from './auth-response.mapper';
import { CurrentUser } from './current-user.decorator';
import { LoginDto, LoginResponseDto } from './dto/login.dto';
import { LogoutDto } from './dto/logout.dto';
import { RefreshDto, RefreshResponseDto } from './dto/refresh.dto';
import { RegisterDto, RegisterResponseDto, UserDto } from './dto/register.dto';
import { JwtAuthGuard } from './jwt-auth.guard';

@ApiTags('auth')
@ApiErrors()
@Controller('auth')
export class AuthController {
    constructor(
        private readonly registerUseCase: RegisterUseCase,
        private readonly loginUseCase: LoginUseCase,
        private readonly refreshUseCase: RefreshUseCase,
        private readonly logoutUseCase: LogoutUseCase,
        private readonly getCurrentUserUseCase: GetCurrentUserUseCase,
        private readonly errors: DomainErrorHttpMapper,
    ) {}

    @Post('register')
    @ApiCreatedResponse({ type: RegisterResponseDto })
    async register(@Body() dto: RegisterDto): Promise<RegisterResponse> {
        const result = await this.registerUseCase.execute(dto);
        if (!result.ok) throw this.errors.toHttpException(result.error);

        return toAuthResponse(result.value);
    }

    @Post('login')
    @HttpCode(HttpStatus.OK)
    @ApiOkResponse({ type: LoginResponseDto })
    async login(@Body() dto: LoginDto): Promise<LoginResponse> {
        const result = await this.loginUseCase.execute(dto);
        if (!result.ok) throw this.errors.toHttpException(result.error);

        return toAuthResponse(result.value);
    }

    @Post('refresh')
    @HttpCode(HttpStatus.OK)
    @ApiOkResponse({ type: RefreshResponseDto })
    async refresh(@Body() dto: RefreshDto): Promise<RefreshResponse> {
        const result = await this.refreshUseCase.execute(dto.refreshToken);
        if (!result.ok) throw this.errors.toHttpException(result.error);

        return result.value;
    }

    @Post('logout')
    @UseGuards(JwtAuthGuard)
    @HttpCode(HttpStatus.NO_CONTENT)
    @ApiAuth()
    @ApiNoContentResponse()
    async logout(@Body() dto: LogoutDto): Promise<void> {
        await this.logoutUseCase.execute(dto.refreshToken);
    }

    @Get('me')
    @UseGuards(JwtAuthGuard)
    @ApiAuth()
    @ApiOkResponse({ type: UserDto })
    async me(@CurrentUser() currentUser: AccessTokenPayload): Promise<User> {
        const result = await this.getCurrentUserUseCase.execute(currentUser.sub);
        if (!result.ok) throw this.errors.toHttpException(result.error);

        return toUserResponse(result.value);
    }
}
