import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { PrismaService } from '../../prisma/prisma.service';
import { PublicApiAuditService } from '../core/public-api-audit.service';
import { PublicApiAuthGuard } from '../core/public-api-auth.guard';
import { PublicApiExceptionFilter } from '../core/public-api-exception.filter';
import { PublicApiIdempotencyInterceptor } from '../core/public-api-idempotency.interceptor';
import { PublicApiIdempotencyService } from '../core/public-api-idempotency.service';
import { PublicApiRateLimitGuard } from '../core/public-api-rate-limit.guard';
import { PublicApiOAuthController } from '../oauth/public-api-oauth.controller';
import { PublicApiOAuthService } from '../oauth/public-api-oauth.service';
import { PublicApiReadController } from '../read/public-api-read.controller';
import { PublicApiReadService } from '../read/public-api-read.service';
import { PublicApiWebhookController } from '../webhooks/public-api-webhook.controller';
import { PublicApiWebhookService } from '../webhooks/public-api-webhook.service';
import { PublicApiWriteController } from '../write/public-api-write.controller';
import { PublicApiWriteService } from '../write/public-api-write.service';
import { setupPublicApiDocs } from './public-api-docs';

/**
 * Chạy thật SwaggerModule (bản 7.x) trên Nest 11 + Express 5 của dự án:
 * tài liệu dựng được, phục vụ đúng đường dẫn, và không chiếm route API.
 */
describe('Tài liệu Public API (Swagger)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [
        PublicApiOAuthController,
        PublicApiWriteController,
        PublicApiWebhookController,
        PublicApiReadController,
      ],
      providers: [
        PublicApiAuthGuard,
        PublicApiRateLimitGuard,
        PublicApiExceptionFilter,
        PublicApiIdempotencyInterceptor,
        { provide: JwtService, useValue: new JwtService({}) },
        { provide: PrismaService, useValue: {} },
        { provide: PublicApiAuditService, useValue: { track: jest.fn() } },
        { provide: PublicApiIdempotencyService, useValue: {} },
        { provide: PublicApiOAuthService, useValue: {} },
        { provide: PublicApiReadService, useValue: {} },
        { provide: PublicApiWriteService, useValue: {} },
        { provide: PublicApiWebhookService, useValue: {} },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    app.setGlobalPrefix('api');
    setupPublicApiDocs(app, []);
    await app.init();
  });

  afterAll(() => app?.close());

  it('openapi.json có đủ nhóm route công khai, có bearer auth', async () => {
    const response = await request(app.getHttpServer()).get('/api/public/v1/openapi.json');
    expect(response.status).toBe(200);
    const paths = Object.keys(response.body.paths);
    expect(paths).toEqual(
      expect.arrayContaining([
        '/api/public/v1/oauth/token',
        '/api/public/v1/prices',
        '/api/public/v1/{resource}',
        '/api/public/v1/{resource}/code/{code}',
        '/api/public/v1/orders',
        '/api/public/v1/invoices/{id}/delivery',
        '/api/public/v1/webhooks',
        '/api/public/v1/webhooks/{id}/deliveries/{deliveryId}/redeliver',
      ]),
    );
    expect(paths.every((path) => path.startsWith('/api/public/v1/'))).toBe(true);
    expect(response.body.components.securitySchemes.bearer).toMatchObject({ scheme: 'bearer' });
    const list = response.body.paths['/api/public/v1/{resource}'].get;
    expect(list.parameters.find((p: any) => p.name === 'resource').schema.enum).toContain('products');
  });

  it('Swagger UI phục vụ tại /api/public/v1/docs', async () => {
    const response = await request(app.getHttpServer()).get('/api/public/v1/docs');
    expect(response.status).toBe(200);
    expect(response.text).toContain('swagger-ui');
  });

  it('route API không bị tài liệu chiếm: GET /products vẫn đòi token', async () => {
    const response = await request(app.getHttpServer()).get('/api/public/v1/products');
    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe('unauthorized');
  });
});
