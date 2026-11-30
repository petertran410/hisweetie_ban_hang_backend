import { ForbiddenException, Injectable } from '@nestjs/common';
import { AuthService } from '../auth/auth.service';
import { PermissionCacheService } from '../permission-cache/permission-cache.service';

const SUPER_ADMIN_ROLE = 'Super Admin';

export type BranchUser = {
  id: number;
  roles?: string[];
  branchIds?: number[];
};

/**
 * Quyền module Tracking tại đúng chi nhánh của dữ liệu (chuyến, xe, query branchId). PermissionsGuard chỉ xét
 * header x-branch-id nên không đủ khi id / branchId trong request thuộc chi nhánh khác.
 */
@Injectable()
export class TrackingBranchAccess {
  constructor(
    private readonly authService: AuthService,
    private readonly permissionCache: PermissionCacheService,
  ) {}

  async assert(user: BranchUser, branchId: number, perm: string) {
    if (await this.can(user, branchId, perm)) return;
    throw new ForbiddenException(
      `Bạn không có quyền ${perm} tại chi nhánh này`,
    );
  }

  async can(user: BranchUser, branchId: number, perm: string) {
    if (user.roles?.includes(SUPER_ADMIN_ROLE)) return true;
    return (
      (user.branchIds ?? []).includes(branchId) &&
      (await this.permissions(user.id, branchId)).includes(perm)
    );
  }

  /** Như PermissionsGuard: quyền theo chi nhánh, cache 60s */
  private async permissions(userId: number, branchId: number) {
    const cached = this.permissionCache.getBranch(userId, branchId);
    if (cached) return cached;
    const permissions = await this.authService.getPermissionsForBranch(
      userId,
      branchId,
    );
    this.permissionCache.setBranch(userId, branchId, permissions);
    return permissions;
  }
}
