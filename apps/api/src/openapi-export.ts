import 'reflect-metadata';

import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { NestFactory } from '@nestjs/core';

import { buildOpenApiDocument, configureApiPrefix } from '@presentation/openapi/openapi';

/**
 * Writes the OpenAPI spec to `apps/api/openapi.json` without a database or secrets:
 * the app starts in preview mode, so no provider is created and nothing connects anywhere.
 * Run with `pnpm --filter @app/api openapi` after changing a controller or a contract.
 */
const PLACEHOLDER_ENV: Record<string, string> = {
    DATABASE_URL: 'postgresql://openapi:openapi@localhost:5432/openapi',
    ACCESS_TOKEN_SECRET: 'openapi-export-placeholder-secret-not-used',
    REFRESH_TOKEN_SECRET: 'openapi-export-placeholder-secret-not-used',
};

async function exportSpec(): Promise<void> {
    for (const [key, value] of Object.entries(PLACEHOLDER_ENV)) process.env[key] ??= value;

    // Imported after the env is set: config validation runs when the module is loaded.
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
