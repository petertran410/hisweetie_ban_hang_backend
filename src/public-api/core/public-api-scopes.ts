/**
 * Danh mục resource và scope của Public API — nguồn sự thật duy nhất, dùng
 * chung cho guard, đường đọc, webhook, trang quản trị và tài liệu OpenAPI.
 */

/** Resource đọc được qua `GET /{resource}`. `settings` đã bị bỏ (cấu hình nội bộ). */
export const PUBLIC_READ_RESOURCES = [
  'branches',
  'customer-types',
  'customer-groups',
  'customers',
  'products',
  'inventories',
  'orders',
  'invoices',
  'return-orders',
  'categories',
  'trademarks',
  'sale-channels',
  'bank-accounts',
  'users',
  'suppliers',
  'supplier-groups',
  'price-books',
  'price-book-details',
  'purchase-orders',
  'transfers',
  'cashflows',
  'surcharges',
  'locations',
  'order-suppliers',
  'consignments',
  'supplier-returns',
  // ── Smax / chat (chỉ đọc). Token Smax (smax_user_tokens) không bao giờ mở. ──
  'leads',
  'lead-conversations',
  'lead-handovers',
  'lead-forms',
  'lead-form-submissions',
  'smax-channels',
  'smax-channel-users',
  'smax-conversations',
  'smax-messages',
  'smax-conversation-labels',
  'customer-zalo-contacts',
  'chat-quick-replies',
  'customer-reorder-reminders',
  'smax-intel-versions',
  'smax-message-intel',
  'smax-intel-reviews',
  'smax-intel-exclusions',
  'smax-intel-alerts',
  'smax-intel-runtime',
] as const;

export type PublicResource = (typeof PUBLIC_READ_RESOURCES)[number];

/** Tên cũ còn được nhận để không vỡ client đã viết theo tài liệu trước. */
export const RESOURCE_ALIASES: Record<string, PublicResource> = {
  surchages: 'surcharges',
};

export function normalizeResource(value: string): PublicResource | null {
  const resolved = RESOURCE_ALIASES[value] ?? value;
  return (PUBLIC_READ_RESOURCES as readonly string[]).includes(resolved)
    ? (resolved as PublicResource)
    : null;
}

/** Scope ghi và scope đặc biệt (không gắn với `GET /{resource}`). */
export const PUBLIC_SPECIAL_SCOPES = {
  'customers:write': 'Tạo/sửa khách hàng, địa chỉ, nhóm khách hàng',
  'products:write': 'Tạo/sửa/ngừng kinh doanh sản phẩm',
  'categories:write': 'Tạo/sửa nhóm hàng',
  'orders:write': 'Tạo/sửa/hủy đơn đặt hàng',
  'invoices:write': 'Tạo/sửa/hủy hóa đơn (trừ kho, ghi công nợ)',
  'payments:write': 'Ghi nhận thanh toán cho đơn hàng và hóa đơn',
  'deliveries:write': 'Cập nhật trạng thái giao, mã vận đơn, phí vận chuyển của hóa đơn',
  'customer-ledger:read': 'Xem sổ công nợ khách hàng',
  'inventory-cost:read': 'Xem giá vốn (tồn kho, giá chuyển hàng)',
  'webhooks:manage': 'Đăng ký và quản lý webhook',
} as const;

export type PublicSpecialScope = keyof typeof PUBLIC_SPECIAL_SCOPES;

export const RESOURCE_LABELS: Record<PublicResource, string> = {
  branches: 'Chi nhánh',
  'customer-types': 'Loại khách hàng',
  'customer-groups': 'Nhóm khách hàng',
  customers: 'Khách hàng',
  products: 'Sản phẩm',
  inventories: 'Tồn kho',
  orders: 'Đơn đặt hàng',
  invoices: 'Hóa đơn',
  'return-orders': 'Trả hàng',
  categories: 'Nhóm hàng',
  trademarks: 'Thương hiệu',
  'sale-channels': 'Kênh bán',
  'bank-accounts': 'Tài khoản ngân hàng',
  users: 'Nhân viên',
  suppliers: 'Nhà cung cấp',
  'supplier-groups': 'Nhóm nhà cung cấp',
  'price-books': 'Bảng giá',
  'price-book-details': 'Giá từng sản phẩm trong bảng giá',
  'purchase-orders': 'Nhập hàng',
  transfers: 'Chuyển hàng',
  cashflows: 'Sổ quỹ',
  surcharges: 'Thu khác',
  locations: 'Khu vực',
  'order-suppliers': 'Đặt hàng nhập',
  consignments: 'Ký gửi',
  'supplier-returns': 'Trả hàng nhập',
  leads: 'Khách tiềm năng',
  'lead-conversations': 'Hội thoại của khách tiềm năng',
  'lead-handovers': 'Chuyển giao khách tiềm năng',
  'lead-forms': 'Form thu khách tiềm năng',
  'lead-form-submissions': 'Lượt gửi form',
  'smax-channels': 'Kênh Smax',
  'smax-channel-users': 'Kênh Smax ↔ nhân viên',
  'smax-conversations': 'Hội thoại Smax',
  'smax-messages': 'Tin nhắn Smax',
  'smax-conversation-labels': 'Nhãn phân loại hội thoại',
  'customer-zalo-contacts': 'ID Zalo của khách',
  'chat-quick-replies': 'Tin nhắn nhanh',
  'customer-reorder-reminders': 'Nhắc khách đặt lại',
  'smax-intel-versions': 'Phân tích tin: phiên bản',
  'smax-message-intel': 'Phân tích tin: kết quả',
  'smax-intel-reviews': 'Phân tích tin: chấm tay',
  'smax-intel-exclusions': 'Phân tích tin: hội thoại loại trừ',
  'smax-intel-alerts': 'Phân tích tin: cảnh báo',
  'smax-intel-runtime': 'Phân tích tin: trạng thái chạy',
};

/** Resource thuộc nhóm Smax / chat — trang quản trị hiện thành nhóm riêng. */
export const SMAX_RESOURCES: readonly PublicResource[] = PUBLIC_READ_RESOURCES.slice(
  PUBLIC_READ_RESOURCES.indexOf('leads'),
);

export function readScope(resource: PublicResource): string {
  return `${resource}:read`;
}

export const ALL_PUBLIC_SCOPES: readonly string[] = [
  ...PUBLIC_READ_RESOURCES.map(readScope),
  ...Object.keys(PUBLIC_SPECIAL_SCOPES),
];

const SCOPE_SET = new Set(ALL_PUBLIC_SCOPES);

export function isKnownScope(scope: string): boolean {
  return SCOPE_SET.has(scope);
}

/** Bỏ trùng, bỏ scope lạ, giữ thứ tự của danh mục để so sánh/hiển thị ổn định. */
export function normalizeScopes(scopes: readonly string[] | null | undefined) {
  const wanted = new Set((scopes ?? []).map((scope) => scope.trim()));
  return ALL_PUBLIC_SCOPES.filter((scope) => wanted.has(scope));
}

/** Bộ scope gợi ý theo từng kiểu tích hợp — chỉ để tick nhanh trên trang quản trị. */
export const PUBLIC_SCOPE_PRESETS: Record<
  'website' | 'crm' | 'accounting' | 'shipping' | 'smax',
  { label: string; description: string; scopes: string[] }
> = {
  website: {
    label: 'Website / sàn TMĐT',
    description:
      'Đọc sản phẩm, giá, tồn kho; đẩy đơn/hóa đơn và thanh toán vào POS',
    scopes: [
      'branches:read',
      'categories:read',
      'trademarks:read',
      'products:read',
      'price-books:read',
      'price-book-details:read',
      'inventories:read',
      'sale-channels:read',
      'bank-accounts:read',
      'customers:read',
      'customers:write',
      'orders:read',
      'orders:write',
      'invoices:read',
      'invoices:write',
      'payments:write',
      'webhooks:manage',
    ],
  },
  crm: {
    label: 'CRM',
    description: 'Đồng bộ khách hàng, nhóm, công nợ và lịch sử mua hàng',
    scopes: [
      'branches:read',
      'users:read',
      'customer-types:read',
      'customer-groups:read',
      'customers:read',
      'customers:write',
      'customer-ledger:read',
      'orders:read',
      'invoices:read',
      'return-orders:read',
      'webhooks:manage',
    ],
  },
  accounting: {
    label: 'Kế toán / BI',
    description: 'Chỉ đọc chứng từ, thu chi, nhập hàng, chuyển kho',
    scopes: [
      'branches:read',
      'users:read',
      'categories:read',
      'products:read',
      'inventories:read',
      'inventory-cost:read',
      'customers:read',
      'customer-ledger:read',
      'suppliers:read',
      'supplier-groups:read',
      'bank-accounts:read',
      'orders:read',
      'invoices:read',
      'return-orders:read',
      'consignments:read',
      'cashflows:read',
      'surcharges:read',
      'purchase-orders:read',
      'order-suppliers:read',
      'supplier-returns:read',
      'transfers:read',
    ],
  },
  shipping: {
    label: 'Vận chuyển',
    description: 'Đọc hóa đơn cần giao, cập nhật trạng thái giao và mã vận đơn',
    scopes: [
      'branches:read',
      'orders:read',
      'invoices:read',
      'deliveries:write',
      'webhooks:manage',
    ],
  },
  smax: {
    label: 'Smax / Chat',
    description:
      'Đọc khách tiềm năng, hội thoại, tin nhắn (lưu 30 ngày) và kết quả phân tích tin',
    scopes: [
      'users:read',
      'customers:read',
      ...PUBLIC_READ_RESOURCES.slice(PUBLIC_READ_RESOURCES.indexOf('leads')).map(
        (resource) => `${resource}:read`,
      ),
      'webhooks:manage',
    ],
  },
};
