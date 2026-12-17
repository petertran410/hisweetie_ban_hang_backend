import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { RequirePermissions } from '../../auth/decorators/permissions.decorator';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { WebhookDeliveriesQueryDto } from '../webhooks/dto/public-webhook.dto';
import {
  CreatePublicApiClientDto,
  PublicApiLogsQueryDto,
  PublicApiUsageQueryDto,
  UpdatePublicApiClientDto,
} from './dto/public-api-admin.dto';
import { PublicApiAdminService } from './public-api-admin.service';

/**
 * Admin API nội bộ của POS (JWT nhân viên + quyền `public_api:manage`), không
 * nằm trong tài liệu Public API cho đối tác.
 */
@ApiExcludeController()
@Controller('public-api/clients')
@UseGuards(JwtAuthGuard)
@RequirePermissions('public_api:manage')
export class PublicApiAdminController {
  constructor(private readonly service: PublicApiAdminService) {}

  /** Đặt trước `:id`. */
  @Get('meta')
  meta() {
    return this.service.meta();
  }

  @Get()
  findAll() {
    return this.service.findAll();
  }

  @Post()
  create(@Body() dto: CreatePublicApiClientDto) {
    return this.service.create(dto);
  }

  @Get(':id')
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.findOne(id);
  }

  @Patch(':id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePublicApiClientDto,
  ) {
    return this.service.update(id, dto);
  }

  @Post(':id/rotate-secret')
  rotateSecret(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.rotateSecret(id);
  }

  @Post(':id/activate')
  activate(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.setActive(id, true);
  }

  @Post(':id/deactivate')
  deactivate(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.setActive(id, false);
  }

  @Get(':id/usage')
  usage(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: PublicApiUsageQueryDto,
  ) {
    return this.service.usage(id, query);
  }

  @Get(':id/logs')
  logs(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: PublicApiLogsQueryDto,
  ) {
    return this.service.logs(id, query);
  }

  @Get(':id/webhooks')
  webhooks(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.listWebhooks(id);
  }

  @Get(':id/webhooks/:webhookId/deliveries')
  webhookDeliveries(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('webhookId', ParseUUIDPipe) webhookId: string,
    @Query() query: WebhookDeliveriesQueryDto,
  ) {
    return this.service.webhookDeliveries(id, webhookId, query);
  }

  @Post(':id/webhooks/:webhookId/pause')
  pauseWebhook(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('webhookId', ParseUUIDPipe) webhookId: string,
  ) {
    return this.service.pauseWebhook(id, webhookId);
  }

  @Post(':id/webhooks/:webhookId/resume')
  resumeWebhook(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('webhookId', ParseUUIDPipe) webhookId: string,
  ) {
    return this.service.resumeWebhook(id, webhookId);
  }

  @Delete(':id/webhooks/:webhookId')
  removeWebhook(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('webhookId', ParseUUIDPipe) webhookId: string,
  ) {
    return this.service.removeWebhook(id, webhookId);
  }
}
