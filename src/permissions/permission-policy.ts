const RETIRED_PERMISSION_NAMES = new Set(['orders:delete']);

export function isRetiredPermissionName(name: string): boolean {
  return RETIRED_PERMISSION_NAMES.has(name);
}

/**
 * Quyền mọi tài khoản POS mặc định có, dạng chung (không theo chi nhánh):
 * - `salo:update`: Salo2 kiểm tra / tải bản cập nhật từ máy chủ POS (`salo2-releases`).
 *
 * Vẫn tắt được cho từng người bằng quyền cấm riêng (`deny`) hoặc cấm theo chi nhánh.
 */
export const DEFAULT_PERMISSION_NAMES: readonly string[] = ['salo:update'];

/** `permissions` cộng thêm các quyền mặc định, trừ quyền `isDenied` trả `true`. */
export function withDefaultPermissions(
  permissions: Iterable<string>,
  isDenied: (name: string) => boolean = () => false,
): string[] {
  const out = new Set(permissions);
  for (const name of DEFAULT_PERMISSION_NAMES) {
    if (!isDenied(name)) out.add(name);
  }
  return [...out];
}
