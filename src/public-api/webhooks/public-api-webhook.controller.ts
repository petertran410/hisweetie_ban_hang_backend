import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '../../auth/decorators/public.decorator';
import { PublicApiAuthGuard } from '../core/public-api-auth.guard';
import {
  PublicApiClient,
  PublicApiClientContext,
  RequireScope,
} from '../core/public-api-context';
import { PublicApiExceptionFilter } from '../core/public-api-exception.filter';
import { PublicApiRateLimitGuard } from '../core/public-api-rate-limit.guard';
import {
  RegisterWebhookDto,
  UpdateWebhookDto,
  WebhookDeliveriesQueryDto,
} from './dto/public-webhook.dto';
import { PublicApiWebhookService } from './public-api-webhook.service';

/** Đăng ký đặt TRƯỚC controller đọc trong module để `GET /webhooks` không rơi vào `:resource`. */
@Public()
@SkipThrottle({ default: true })
@UseFilters(PublicApiExceptionFilter)
@UseGuards(PublicApiAuthGuard, PublicApiRateLimitGuard)
@RequireScope('webhooks:manage')
@ApiTags('Webhook')
@ApiBearerAuth()
@Controller('public/v1/webhooks')
export class PublicApiWebhookController {
  constructor(private readonly webhooks: PublicApiWebhookService) {}

  @ApiOperation({ summary: 'Đăng ký (hoặc cập nhật) webhook cho 1 resource + URL' })
  @Post()
  register(
    @Body() dto: RegisterWebhookDto,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.webhooks.register(client, dto);
  }

  @ApiOperation({ summary: 'Danh sách webhook của client' })
  @Get()
  list(@PublicApiClient() client: PublicApiClientContext) {
    return this.webhooks.list(client.id);
  }

  @ApiOperation({ summary: 'Chi tiết webhook + 10 lần gửi gần nhất' })
  @Get(':id')
  get(
    @Param('id', ParseUUIDPipe) id: string,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.webhooks.get(client.id, id);
  }

  @ApiOperation({ summary: 'Sửa URL / lọc sự kiện / bật tắt' })
  @Put(':id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateWebhookDto,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.webhooks.update(client, id, dto);
  }

  @ApiOperation({ summary: 'Hủy đăng ký webhook' })
  @Delete(':id')
  remove(
    @Param('id', ParseUUIDPipe) id: string,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.webhooks.remove(client.id, id);
  }

  @ApiOperation({ summary: 'Cấp khóa ký mới (trả về 1 lần)' })
  @Post(':id/rotate-secret')
  rotateSecret(
    @Param('id', ParseUUIDPipe) id: string,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.webhooks.rotateSecret(client.id, id);
  }

  @ApiOperation({ summary: 'Gửi sự kiện webhook.ping để kiểm tra endpoint + chữ ký' })
  @Post(':id/test')
  test(
    @Param('id', ParseUUIDPipe) id: string,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.webhooks.test(client.id, id);
  }

  @ApiOperation({ summary: 'Bật lại webhook đang tạm dừng/lỗi' })
  @Post(':id/resume')
  resume(
    @Param('id', ParseUUIDPipe) id: string,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.webhooks.resume(client.id, id);
  }

  /** Đường cũ — nay = resume (không gửi ngay để tránh gửi trùng với cron). */
  @ApiOperation({ summary: '[Cũ] = resume' })
  @Post(':id/retry')
  retry(
    @Param('id', ParseUUIDPipe) id: string,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.webhooks.resume(client.id, id);
  }

  @ApiOperation({ summary: 'Lịch sử gửi (phân trang lùi theo before)' })
  @Get(':id/deliveries')
  deliveries(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: WebhookDeliveriesQueryDto,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.webhooks.listDeliveries(client.id, id, query);
  }

  @ApiOperation({ summary: 'Chi tiết 1 lần gửi, kèm payload' })
  @Get(':id/deliveries/:deliveryId')
  delivery(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('deliveryId') deliveryId: string,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.webhooks.getDelivery(client.id, id, deliveryId);
  }

  @ApiOperation({ summary: 'Gửi lại đúng payload cũ (cùng eventId)' })
  @Post(':id/deliveries/:deliveryId/redeliver')
  redeliver(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('deliveryId') deliveryId: string,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.webhooks.redeliver(client.id, id, deliveryId);
  }
}
