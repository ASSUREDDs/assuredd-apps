import 'reflect-metadata';

import { ZodValidationPipe } from 'nestjs-zod';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';

import type { Env } from '@infrastructure/config';
import { buildOpenApiDocument, configureApiPrefix, serveOpenApi } from '@presentation/openapi/openapi';
import { GlobalExceptionFilter } from '@presentation/shared/global-exception.filter';

import { AppModule } from './app.module';

async function bootstrap(): Promise<void> {
    const app = await NestFactory.create(AppModule);

    app.enableShutdownHooks();
    configureApiPrefix(app);
    app.useGlobalPipes(new ZodValidationPipe());
    app.useGlobalFilters(new GlobalExceptionFilter());

    const cfg = app.get<ConfigService<Env, true>>(ConfigService);

    const docsEnabled = cfg.get('API_DOCS_ENABLED', { infer: true }) ?? cfg.get('NODE_ENV', { infer: true }) !== 'production';
    if (docsEnabled) serveOpenApi(app, buildOpenApiDocument(app));

    await app.listen(cfg.get('PORT', { infer: true }), '0.0.0.0');
}

void bootstrap();
