import { cleanupOpenApiDoc } from 'nestjs-zod';
import { API_BASE_PATH } from '@app/contracts';
import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, type OpenAPIObject, SwaggerModule } from '@nestjs/swagger';

/** `v1`: every controller is served under it, except the health check used by infrastructure. */
export const API_PREFIX = API_BASE_PATH.replace(/^\//, '');

export function configureApiPrefix(app: INestApplication): void {
    app.setGlobalPrefix(API_PREFIX, { exclude: ['health'] });
}

const DESCRIPTION = [
    'ASSURED last-meter navigation API.',
    '',
    'Errors always have the body `{ code, message, issues? }`. `code` is stable; `message` may change.',
    'Writes marked with the `Idempotency-Key` header are safe to retry with the same key.',
].join('\n');

/** Builds the OpenAPI document from the controllers and their zod DTOs. Call after `configureApiPrefix`. */
export function buildOpenApiDocument(app: INestApplication): OpenAPIObject {
    const config = new DocumentBuilder()
        .setOpenAPIVersion('3.1.0')
        .setTitle('ASSURED API')
        .setDescription(DESCRIPTION)
        .setVersion('1')
        .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT' })
        .build();

    // zod 4 emits JSON Schema 2020-12 (tuples as `prefixItems`), which only OpenAPI 3.1 allows.
    return cleanupOpenApiDoc(SwaggerModule.createDocument(app, config), { version: '3.1' });
}

/** Serves the spec at `/v1/openapi.json` and Swagger UI at `/v1/docs`. */
export function serveOpenApi(app: INestApplication, document: OpenAPIObject): void {
    SwaggerModule.setup(`${API_PREFIX}/docs`, app, document, {
        jsonDocumentUrl: `${API_PREFIX}/openapi.json`,
    });
}
