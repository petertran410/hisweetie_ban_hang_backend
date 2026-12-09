import { Controller, Get, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { RequirePermissions } from '../auth/decorators/permissions.decorator';
import { KhoVanIssueQueryDto, KhoVanQueryDto } from './kho-van.dto';
import {
  KHO_VAN_PERMISSION,
  KhoVanService,
  type KhoVanUser,
} from './kho-van.service';

type AuthedRequest = { user: KhoVanUser };

/**
 * Báo cáo Kho vận (/bao-cao/kho-van): Trưởng BP Kho, Kế toán kho, Điều phối kho, Phó giám đốc. Chỉ số liệu các
 * chi nhánh người xem có quyền `reports:kho_van`.
 */
@ApiTags('Reports - Kho vận')
@ApiBearerAuth()
@Controller('reports/kho-van')
export class KhoVanController {
  constructor(private readonly service: KhoVanService) {}

  /** Chi nhánh xem được (bộ lọc Chi nhánh). */
  @Get('branches')
  @RequirePermissions(KHO_VAN_PERMISSION)
  branches(@Req() req: AuthedRequest) {
    return this.service.branches(req.user);
  }

  @Get('overview')
  @RequirePermissions(KHO_VAN_PERMISSION)
  overview(@Query() q: KhoVanQueryDto, @Req() req: AuthedRequest) {
    return this.service.overview(req.user, q);
  }

  @Get('packing')
  @RequirePermissions(KHO_VAN_PERMISSION)
  packing(@Query() q: KhoVanQueryDto, @Req() req: AuthedRequest) {
    return this.service.packing(req.user, q);
  }

  @Get('loading')
  @RequirePermissions(KHO_VAN_PERMISSION)
  loading(@Query() q: KhoVanQueryDto, @Req() req: AuthedRequest) {
    return this.service.loading(req.user, q);
  }

  @Get('delivery')
  @RequirePermissions(KHO_VAN_PERMISSION)
  delivery(@Query() q: KhoVanQueryDto, @Req() req: AuthedRequest) {
    return this.service.delivery(req.user, q);
  }

  @Get('compliance')
  @RequirePermissions(KHO_VAN_PERMISSION)
  compliance(@Query() q: KhoVanQueryDto, @Req() req: AuthedRequest) {
    return this.service.compliance(req.user, q);
  }

  /** Danh sách hoá đơn của một mục "Cần xử lý". */
  @Get('issues')
  @RequirePermissions(KHO_VAN_PERMISSION)
  issues(@Query() q: KhoVanIssueQueryDto, @Req() req: AuthedRequest) {
    return this.service.issues(req.user, q);
  }
}
