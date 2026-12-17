import { INestApplication, Logger } from '@nestjs/common';
import { DocumentBuilder, OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import { PublicApiModule } from '../public-api.module';

export const PUBLIC_API_DOCS_PATH = 'api/public/v1/docs';
export const PUBLIC_API_OPENAPI_PATH = 'api/public/v1/openapi.json';

const DESCRIPTION = `
API cho phần mềm bên thứ 3 (website, sàn TMĐT, CRM, kế toán/BI, vận chuyển) kết nối vào POS.

1. Lấy token: \`POST /api/public/v1/oauth/token\` (client_credentials), gửi kèm \`Authorization: Bearer <token>\` ở mọi request khác.
2. Mỗi client chỉ gọi được các quyền (scope) quản trị viên POS đã cấp — thiếu quyền trả 403 \`insufficient_scope\`.
3. Hạn mức theo client mỗi giờ: xem header \`X-RateLimit-*\`; vượt trả 429 + \`Retry-After\`.
4. Lệnh ghi nên gửi \`Idempotency-Key\` để gọi lại an toàn khi mất kết nối.
5. Lỗi luôn có \`error.code\` (máy đọc) và \`error.requestId\` (gửi kèm khi cần hỗ trợ).
`.trim();

/** Chỉ giữ đường dẫn `/api/public/v1/*` — phòng khi module có thêm controller nội bộ. */
export function buildPublicApiDocument(
  app: INestApplication,
  // eslint-disable-next-line @typescript-eslint/ban-types
  include: Function[] = [PublicApiModule],
): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('Hisweetie POS — Public API')
    .setDescription(DESCRIPTION)
    .setVersion('1.1')
    .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT' })
    .build();
  const document = SwaggerModule.createDocument(app, config, { include });
  document.paths = Object.fromEntries(
    Object.entries(document.paths).filter(([path]) =>
      path.startsWith('/api/public/v1/'),
    ),
  );
  return document;
}

/**
 * Phục vụ Swagger UI tại `/api/public/v1/docs` và JSON tại
 * `/api/public/v1/openapi.json`. Gọi trước `app.listen()` để các route này
 * đứng trước route động `GET /public/v1/:resource`.
 *
 * Lỗi dựng tài liệu chỉ ghi cảnh báo — không bao giờ chặn backend khởi động.
 * Tắt bằng `PUBLIC_API_DOCS_ENABLED=false`.
 */
export function setupPublicApiDocs(
  app: INestApplication,
  // eslint-disable-next-line @typescript-eslint/ban-types
  include?: Function[],
) {
  if (process.env.PUBLIC_API_DOCS_ENABLED === 'false') return;
  const logger = new Logger('PublicApiDocs');
  try {
    const document = buildPublicApiDocument(app, include);
    SwaggerModule.setup(PUBLIC_API_DOCS_PATH, app, document, {
      jsonDocumentUrl: PUBLIC_API_OPENAPI_PATH,
      customSiteTitle: 'Hisweetie POS — Public API',
      swaggerOptions: { persistAuthorization: false, docExpansion: 'none' },
    });
  } catch (error) {
    logger.warn(
      `Không dựng được tài liệu Public API: ${(error as Error).message}`,
    );
  }
}
