import 'reflect-metadata';

import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { NestFactory } from '@nestjs/core';

import { buildOpenApiDocument, configureApiPrefix } from '@presentation/openapi/openapi';

const PLACEHOLDER_ENV: Record<string, string> = {
    DATABASE_URL: 'postgresql://openapi:openapi@localhost:5432/openapi',
    ACCESS_TOKEN_SECRET: 'openapi-export-placeholder-secret-not-used',
    REFRESH_TOKEN_SECRET: 'openapi-export-placeholder-secret-not-used',
};

async function exportSpec(): Promise<void> {
    for (const [key, value] of Object.entries(PLACEHOLDER_ENV)) process.env[key] ??= value;

    const { AppModule } = await import('./app.module');
    const app = await NestFactory.create(AppModule, { preview: true, logger: false });
    configureApiPrefix(app);

    const document = buildOpenApiDocument(app);
    const target = resolve(__dirname, '..', 'openapi.json');
    writeFileSync(target, `${JSON.stringify(document, null, 2)}\n`);
    await app.close();

    console.log(`OpenAPI spec written to ${target}`);
}

void exportSpec();
