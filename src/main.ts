import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { join } from 'path';
import { existsSync, mkdirSync } from 'fs';
import helmet from 'helmet';
import { setupPublicApiDocs } from './public-api/docs/public-api-docs';
import * as compression from 'compression';
import * as cookieParser from 'cookie-parser';
import { PrismaService } from './prisma/prisma.service';
import { createPublicationPdfMiddleware } from './upload/publication-pdf.middleware';
import { privateUploadsGuard } from './upload/private-uploads.middleware';
import { selectPublicationDisplayName } from './upload/publication-pdf-title';
import { startEventLoopMonitor } from './common/monitoring/event-loop-monitor';
import { isCorsOriginAllowed } from './common/cors-origin.util';
import { compressUnlessAiStream } from './ai-assistant/ai-stream.util';
import { RedisIoAdapter } from './redis/redis-io.adapter';

(BigInt.prototype as any).toJSON = function () {
  return this.toString();
};

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
  });

  // Khi Docker tắt slot cũ lúc deploy blue/green (SIGTERM), Nest chạy các hook
  // onModuleDestroy (dừng cron, đóng Prisma/Redis) rồi thoát gọn. Thiếu dòng này,
  // app bỏ qua SIGTERM, Docker chờ 10s rồi SIGKILL; một lần như vậy đã làm
  // app-green kẹt ở trạng thái "đang chạy" (20/12).
  app.enableShutdownHooks();

  // Tin tưởng reverse proxy phía trước (nginx publish 3060:80, app chỉ
  // expose nội bộ trong hisweetie-network → mọi request đều qua đúng 1 hop nginx).
  // Đặt = 1 (KHÔNG dùng true) để express lấy IP do nginx ghi nhận, chống
  // client giả mạo header X-Forwarded-For nhằm né rate-limit.
  app.set('trust proxy', 1);

  // Lúc deploy blue/green hai slot cùng sống: socket.io chia sẻ sự kiện qua Redis.
  // Chưa đặt REDIS_URL thì giữ adapter mặc định (chạy trong RAM như cũ).
  const redisUrl = process.env.REDIS_URL?.trim();
  if (redisUrl) app.useWebSocketAdapter(new RedisIoAdapter(app, redisUrl));

  // Security headers (chống clickjacking, MIME-sniffing, ...).
  // - contentSecurityPolicy: tắt vì app có Swagger UI và phục vụ ảnh tĩnh
  //   cho frontend ở domain khác; bật CSP mặc định dễ chặn nhầm.
  // - crossOriginResourcePolicy cross-origin: cho phép frontend khác origin
  //   tải ảnh trong /uploads/.
  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );

  // Nén response (gzip/deflate). Login trả về permissions[]/roles[] khá lớn;
  // nén giúp client mạng yếu / latency cao nhận đủ body nhanh hơn, giảm rủi ro
  // đứt giữa chừng trên chuỗi proxy nhiều hop.
  // Trừ stream trợ lý AI (SSE): nén sẽ dồn sự kiện lại, chữ không chạy dần.
  app.use(compression({ filter: compressUnlessAiStream }));
  // Đọc cookie refresh token (hs_rt) cho /api/auth/refresh, /logout.
  app.use(cookieParser());

  app.useBodyParser('json', { limit: '20mb' });
  // OAuth 2.0 client-credentials libraries commonly submit form-urlencoded bodies.
  app.useBodyParser('urlencoded', { extended: true, limit: '20mb' });
  // text/plain cho nguồn ngoài gửi tin nhắn thô (vd MacroDroid) — không bọc JSON.
  app.useBodyParser('text', { type: ['text/plain'], limit: '1mb' });

  app.enableCors({
    origin: (origin, callback) => {
      callback(null, isCorsOriginAllowed(origin));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-Requested-With',
      'X-CSRF-Token',
      'Accept',
      'Origin',
      'X-Force-Signature',
      'X-Site-Code',
      'X-Branch-Id',
      'X-Request-Id',
      'Idempotency-Key',
    ],
    // Retry-After: FE (khác origin) đọc được thời gian chờ khi bị 429.
    exposedHeaders: ['Set-Cookie', 'Retry-After'],
    maxAge: 86400,
    optionsSuccessStatus: 200,
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: {
        enableImplicitConversion: true,
      },
    }),
  );

  const uploadsPath = join(process.cwd(), 'uploads');
  if (!existsSync(uploadsPath)) {
    mkdirSync(uploadsPath, { recursive: true });
  }

  // Thư mục riêng tư dưới uploads/ (PDF hợp đồng đã ký) không phục vụ công khai.
  // Phải đứng trước static và middleware PDF công bố.
  app.use('/uploads', privateUploadsGuard);

  // Chrome lấy /Title của PDF làm tên trên thanh xem. File công bố cố ý
  // mang tên ngẫu nhiên, nên gắn Title = tên gốc lúc trả về. URL không đổi.
  // Phải đứng trước static, nếu không request bị static phục vụ trước.
  const prisma = app.get(PrismaService);
  app.use(
    createPublicationPdfMiddleware({
      directory: join(uploadsPath, 'products', 'cong-bo'),
      findOriginalName: async (storedFilename) => {
        const documents = await prisma.productDocument.findMany({
          where: { url: { endsWith: `/${storedFilename}` } },
          select: { originalName: true },
        });
        return selectPublicationDisplayName(
          documents.map((document) => document.originalName),
        );
      },
    }),
  );

  // Tên file upload là `${timestamp}-${random}${ext}` → không bao giờ bị ghi đè,
  // nên cache vĩnh viễn an toàn. Tránh việc mở lại phiếu cũ phải tải lại ảnh.
  app.useStaticAssets(uploadsPath, {
    prefix: '/uploads/',
    maxAge: '1y',
    immutable: true,
    // File người dùng tải lên chỉ để hiển thị/tải về, không được chạy như trang
    // web trên domain backend (vd. .html/.svg cũ). Trừ PDF để trình xem PDF
    // của trình duyệt hoạt động bình thường. Ảnh/video nhúng trong web không
    // bị ảnh hưởng (CSP của file ảnh không áp lên trang nhúng nó).
    setHeaders: (res, filePath) => {
      if (!filePath.toLowerCase().endsWith('.pdf')) {
        res.setHeader(
          'Content-Security-Policy',
          "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox",
        );
      }
    },
  });

  app.setGlobalPrefix('api');
  // Tài liệu Public API cho đối tác (Swagger UI + openapi.json). Lỗi chỉ log cảnh báo.
  setupPublicApiDocs(app);

  const port = process.env.PORT || 3060;
  const server = await app.listen(port);
  // Chuỗi proxy trước app: Cloudflare (proxied) → NAS public (Synology
  // Reverse Proxy) → nginx container (keepalive_timeout rất lớn) → Node.
  // Node default keepAliveTimeout=5s → NHỎ NHẤT trong chuỗi: sau 5s idle Node
  // đóng TCP trong khi các layer trên vẫn giữ connection để tái sử dụng, khiến
  // request kế tiếp (đặc biệt từ client latency cao) rơi vào socket đã chết →
  // ERR_CONNECTION_CLOSED. Nâng lên 65s để Node KHÔNG phải là bên đóng trước.
  // headersTimeout phải > keepAliveTimeout để tránh race đóng khi đang đọc header.
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;
  startEventLoopMonitor();
  console.log(
    `CORS allowed origins: ${process.env.CORS_ORIGIN || 'None set - requests may be blocked'}`,
  );
}
bootstrap();
