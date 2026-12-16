import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import {
  AssignableQueryDto,
  ConversationTasksQueryDto,
  CreateSalo2TaskDto,
  ListSalo2TasksQueryDto,
  Salo2TaskStatsQueryDto,
  TaskActorDto,
  TaskProgressDto,
  TaskRemindDto,
} from './dto/salo2-task.dto';
import { Salo2TasksService } from './salo2-tasks.service';
import { CONVERSATION_KEY_RE } from './salo2-tasks.util';

export const ZALO_GLOBAL_ID_HEADER = 'x-zalo-global-id';

type AuthedRequest = Request & { user?: { id?: number } };

/**
 * Salo2 — Giao việc. Mọi API chỉ trả / cho thao tác trên việc người gọi có liên quan (người giao, người làm, người
 * theo dõi); người gọi = tài khoản POS + tài khoản Zalo (header `X-Zalo-Global-Id`, đã liên kết qua POST /salo/links).
 */
@ApiTags('Salo2 tasks')
@ApiBearerAuth()
@ApiHeader({
  name: 'X-Zalo-Global-Id',
  description: 'Mã chung Zalo của tài khoản đang dùng trên Salo2',
})
@Controller('salo2-tasks')
export class Salo2TasksController {
  constructor(private readonly tasks: Salo2TasksService) {}

  private me(req: AuthedRequest, globalId?: string) {
    return this.tasks.resolveViewer(req.user!.id!, globalId);
  }

  @Post()
  @HttpCode(201)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  @ApiOperation({ summary: 'Giao việc' })
  async create(
    @Req() req: AuthedRequest,
    @Headers(ZALO_GLOBAL_ID_HEADER) gid: string | undefined,
    @Body() dto: CreateSalo2TaskDto,
  ) {
    return this.tasks.create(await this.me(req, gid), dto);
  }

  @Get()
  @ApiOperation({ summary: 'Bảng công việc: tab, lọc, sắp xếp, tìm' })
  async list(
    @Req() req: AuthedRequest,
    @Headers(ZALO_GLOBAL_ID_HEADER) gid: string | undefined,
    @Query() q: ListSalo2TasksQueryDto,
  ) {
    return this.tasks.list(await this.me(req, gid), q);
  }

  @Get('stats')
  @ApiOperation({
    summary: 'Thống kê theo trạng thái + theo người nhận, số việc cần làm',
  })
  async stats(
    @Req() req: AuthedRequest,
    @Headers(ZALO_GLOBAL_ID_HEADER) gid: string | undefined,
    @Query() q: Salo2TaskStatsQueryDto,
  ) {
    return this.tasks.stats(await this.me(req, gid), q);
  }

  /** POST vì danh sách thành viên nhóm có thể dài. */
  @Post('assignable')
  @HttpCode(200)
  @ApiOperation({ summary: 'Thành viên nào đã dùng Salo2 (giao việc được)' })
  async assignable(
    @Req() req: AuthedRequest,
    @Headers(ZALO_GLOBAL_ID_HEADER) gid: string | undefined,
    @Body() dto: AssignableQueryDto,
  ) {
    await this.me(req, gid);
    return this.tasks.assignable(dto);
  }

  @Get('conversation/:key')
  @ApiOperation({
    summary: 'Việc + sự kiện của một hội thoại (thẻ trong chat, sidebar)',
  })
  async conversation(
    @Req() req: AuthedRequest,
    @Headers(ZALO_GLOBAL_ID_HEADER) gid: string | undefined,
    @Param('key') key: string,
    @Query() q: ConversationTasksQueryDto,
  ) {
    if (!CONVERSATION_KEY_RE.test(key)) {
      throw new BadRequestException('Sai mã hội thoại');
    }
    return this.tasks.conversation(
      await this.me(req, gid),
      key,
      q.afterEventId ?? 0,
    );
  }

  @Get(':id')
  @ApiOperation({ summary: 'Chi tiết việc + lịch sử' })
  async get(
    @Req() req: AuthedRequest,
    @Headers(ZALO_GLOBAL_ID_HEADER) gid: string | undefined,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.tasks.get(await this.me(req, gid), id);
  }

  @Post(':id/done')
  @HttpCode(200)
  @ApiOperation({ summary: 'Hoàn thành' })
  async done(
    @Req() req: AuthedRequest,
    @Headers(ZALO_GLOBAL_ID_HEADER) gid: string | undefined,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: TaskActorDto,
  ) {
    return this.tasks.done(await this.me(req, gid), id, dto.actorName);
  }

  @Post(':id/reopen')
  @HttpCode(200)
  @ApiOperation({ summary: 'Mở lại việc đã hoàn thành' })
  async reopen(
    @Req() req: AuthedRequest,
    @Headers(ZALO_GLOBAL_ID_HEADER) gid: string | undefined,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: TaskActorDto,
  ) {
    return this.tasks.reopen(await this.me(req, gid), id, dto.actorName);
  }

  @Post(':id/updates')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  @ApiOperation({ summary: 'Cập nhật tiến độ' })
  async progress(
    @Req() req: AuthedRequest,
    @Headers(ZALO_GLOBAL_ID_HEADER) gid: string | undefined,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: TaskProgressDto,
  ) {
    return this.tasks.progress(
      await this.me(req, gid),
      id,
      dto.text,
      dto.actorName,
    );
  }

  @Post(':id/remind')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiOperation({ summary: 'Nhắc người làm cập nhật' })
  async remind(
    @Req() req: AuthedRequest,
    @Headers(ZALO_GLOBAL_ID_HEADER) gid: string | undefined,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: TaskRemindDto,
  ) {
    return this.tasks.remind(
      await this.me(req, gid),
      id,
      dto.note,
      dto.actorName,
    );
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Xoá việc (người giao)' })
  async remove(
    @Req() req: AuthedRequest,
    @Headers(ZALO_GLOBAL_ID_HEADER) gid: string | undefined,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.tasks.remove(await this.me(req, gid), id);
  }
}
