import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { RequirePermissions } from '../auth/decorators/permissions.decorator';
import { requestHasPermission } from '../auth/request-permissions';
import {
  BackfillQueryDto,
  MarkRemindedDto,
  ReorderListQueryDto,
  ReorderMetricsQueryDto,
} from './customer-reorder.dto';
import {
  CustomerReorderService,
  type ReorderActor,
} from './customer-reorder.service';

type AuthedRequest = { user: { id: number; name: string } };

/** Quyền xem mọi khách + nhóm đối chứng + số đo hiệu quả (Trưởng BP Sale). */
export const REORDER_ALL = 'reports:cskh_reorder_all';

/**
 * Nhắc khách đặt hàng (/bao-cao/CSKH/nhac-khach-dat-hang). Sale (reports:cskh_reorder) chỉ thấy khách mình
 * phụ trách (Sale PIC); có reports:cskh_reorder_all thì thấy tất cả.
 */
@ApiTags('Reports - CSKH')
@ApiBearerAuth()
@Controller('reports/cskh/reorder')
export class CustomerReorderController {
  constructor(private readonly service: CustomerReorderService) {}

  private actor(req: AuthedRequest): ReorderActor {
    return {
      id: req.user.id,
      name: req.user.name,
      all: requestHasPermission(req, REORDER_ALL),
    };
  }

  @Get()
  @RequirePermissions('reports:cskh_reorder')
  list(@Query() q: ReorderListQueryDto, @Req() req: AuthedRequest) {
    return this.service.list(this.actor(req), q);
  }

  @Get('sales')
  @RequirePermissions('reports:cskh_reorder')
  sales(@Req() req: AuthedRequest) {
    return this.service.sales(this.actor(req));
  }

  @Get('metrics')
  @RequirePermissions(REORDER_ALL)
  metrics(@Query() q: ReorderMetricsQueryDto) {
    return this.service.metrics(q);
  }

  /** Trạng thái 1 khách — khung chat POS và app Salo (ai xem được chat là xem được). */
  @Get('customers/:id')
  @RequirePermissions('smax_chat:view')
  customer(@Param('id', ParseIntPipe) id: number, @Req() req: AuthedRequest) {
    return this.service.customerStatus(this.actor(req), id);
  }

  /** Ghi đã nhắc: app Salo (chèn tin nhắc), hoặc Sale đánh dấu tay trên báo cáo. */
  @Post('customers/:id/reminders')
  @RequirePermissions('smax_chat:send')
  remind(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: MarkRemindedDto,
    @Req() req: AuthedRequest,
  ) {
    return this.service.markReminded(this.actor(req), id, dto);
  }

  /** Chụp bù N ngày trước để có số liệu "trước khi nhắc". */
  @Post('backfill')
  @RequirePermissions(REORDER_ALL)
  backfill(@Query() q: BackfillQueryDto) {
    return this.service.backfill(q.days);
  }
}
