import { PublicResource } from '../core/public-api-scopes';
import * as F from './resource-fields';

/** Quan hệ con được phép kèm theo (`?include=`). */
export interface RelationDef {
  /** Tên quan hệ trong Prisma. */
  relation: string;
  /** Khóa trong JSON trả ra; mặc định = `relation`. */
  outputKey?: string;
  fields: readonly string[];
  /** Trường giá vốn — bỏ khi client không có `inventory-cost:read`. */
  costFields?: readonly string[];
  isList: boolean;
  orderBy?: Record<string, 'asc' | 'desc'>;
  /** Lọc dòng con theo chi nhánh client được phép (vd tồn kho trong sản phẩm). */
  branchField?: string;
  /** Lồng 1 cấp: trả về danh sách đối tượng ở cấp dưới (vd nhóm khách hàng). */
  through?: { relation: string; fields: readonly string[] };
}

export interface ResourceDef {
  resource: PublicResource;
  /** Tên delegate Prisma (`prisma.<model>`). */
  model: string;
  fields: readonly string[];
  costFields?: readonly string[];
  /** Khóa là giá trị của `?include=`. */
  includes?: Record<string, RelationDef>;
  /** Quan hệ luôn kèm khi `GET /{resource}/{id}`. */
  getAlways?: readonly string[];
  /** Quan hệ kèm trong payload webhook. */
  webhookIncludes?: readonly string[];
  /** Mặc định chỉ trả bản ghi đang hoạt động, trừ khi `includeInactive`. */
  activeField?: 'isActive' | 'isActivate';
  search?: readonly { field: string; insensitive: boolean }[];
  /**
   * Cột chi nhánh. `restrict` = áp `allowedBranchIds` của client (chứng từ, tồn
   * kho). Danh mục như khách hàng/NCC chỉ hỗ trợ lọc `branchIds`, không bị giới hạn.
   */
  branch?: { fields: readonly string[]; restrict: boolean };
  customerField?: string;
  status?: { field: string; kind: 'int' | 'string' };
  codeField?: string;
  /** Cột ngày nghiệp vụ cho `fromDate`/`toDate`. */
  businessDate?: string;
  /**
   * `productIds`/`productCodes`: lọc cột `productId` ở bảng chính, hoặc ở quan
   * hệ con (khóa include) — vd chỉ lấy dòng giá của vài sản phẩm trong bảng giá.
   */
  productFilter?: { include?: string };
  /** `updatedAt` cho phép null → không phân trang con trỏ được (sót dòng null). */
  noCursor?: boolean;
  /**
   * Cột đánh dấu thay đổi cho con trỏ, webhook và `lastModifiedFrom/To`.
   * Mặc định `updatedAt`. `'id'` = bảng không có cột cập nhật: con trỏ/webhook
   * đi theo `id` tăng dần nên chỉ thấy dòng MỚI, không thấy dòng bị sửa.
   */
  changeField?: string;
  /**
   * Khóa chính khi không phải `id` (vd `pagePid` của kênh Smax): không có
   * `GET /{resource}/{id}`, con trỏ và webhook — tra bằng `/code/{khóa}`.
   */
  keyField?: string;
  /** Cột cho bộ lọc `phone` (so phần chữ số). */
  phoneFields?: readonly string[];
  /** Bộ lọc danh sách giá trị → cột tương ứng. */
  filters?: Partial<Record<ExtraFilter, string>>;
  sortable: readonly string[];
}

/** Bộ lọc danh sách giá trị riêng từng resource (phân tách dấu phẩy, tối đa 100). */
export const EXTRA_FILTERS = [
  'pagePids',
  'tids',
  'msgPids',
  'leadIds',
  'formIds',
  'userIds',
  'priceBookIds',
] as const;
export type ExtraFilter = (typeof EXTRA_FILTERS)[number];
/** Bộ lọc nhận số nguyên dương. */
export const INT_FILTERS: ReadonlySet<ExtraFilter> = new Set([
  'leadIds',
  'formIds',
  'userIds',
  'priceBookIds',
]);

export const changeFieldOf = (def: ResourceDef) => def.changeField ?? 'updatedAt';
export const keyFieldOf = (def: ResourceDef) => def.keyField ?? 'id';
/** Bảng chỉ thêm dòng (đồng bộ theo `id`): mọi dòng webhook gửi đều là `created`. */
export const isAppendOnly = (def: ResourceDef) => changeFieldOf(def) === 'id';
/** Có phân trang con trỏ được không. */
export const supportsSync = (def: ResourceDef) =>
  !def.noCursor && keyFieldOf(def) === 'id';
/**
 * Có webhook được không: chỉ cần khóa `id` (con trỏ webhook lưu `id`).
 * `noCursor` (vd `customer-groups`) vẫn đăng ký được như trước.
 */
export const supportsWebhook = (def: ResourceDef) => keyFieldOf(def) === 'id';

const BASE_SORT = ['createdAt', 'updatedAt', 'id'] as const;

const details = (
  relation: string,
  fields: readonly string[],
  extra: Partial<RelationDef> = {},
): RelationDef => ({
  relation,
  fields,
  isList: true,
  orderBy: { id: 'asc' },
  ...extra,
});

const one = (relation: string, fields: readonly string[]): RelationDef => ({
  relation,
  fields,
  isList: false,
});

export const RESOURCES: Record<PublicResource, ResourceDef> = {
  branches: {
    resource: 'branches',
    model: 'branch',
    fields: F.BRANCH,
    activeField: 'isActive',
    branch: { fields: ['id'], restrict: true },
    codeField: 'code',
    sortable: [...BASE_SORT, 'code', 'name'],
  },
  'customer-types': {
    resource: 'customer-types',
    model: 'customerType',
    fields: F.CUSTOMER_TYPE,
    sortable: [...BASE_SORT, 'name'],
  },
  'customer-groups': {
    resource: 'customer-groups',
    model: 'customerGroup',
    fields: F.CUSTOMER_GROUP,
    search: [{ field: 'name', insensitive: true }],
    noCursor: true,
    sortable: [...BASE_SORT, 'name'],
  },
  customers: {
    resource: 'customers',
    model: 'customer',
    fields: F.CUSTOMER,
    includes: {
      addresses: details('addresses', F.CUSTOMER_ADDRESS, {
        orderBy: undefined,
      }),
      groups: {
        relation: 'customerGroupDetails',
        outputKey: 'customerGroups',
        fields: [],
        isList: true,
        orderBy: { id: 'asc' },
        through: { relation: 'customerGroup', fields: F.CUSTOMER_GROUP },
      },
    },
    getAlways: ['addresses', 'groups'],
    webhookIncludes: ['addresses', 'groups'],
    activeField: 'isActive',
    search: [
      { field: 'name', insensitive: true },
      { field: 'code', insensitive: true },
      { field: 'phone', insensitive: false },
    ],
    branch: { fields: ['branchId'], restrict: false },
    codeField: 'code',
    phoneFields: ['phone', 'contactNumber'],
    sortable: [...BASE_SORT, 'code', 'name'],
  },
  // ⚠ ĐÓNG BĂNG — đối tác đang dùng. Giữ đúng include/getAlways/search như bản cũ.
  products: {
    resource: 'products',
    model: 'product',
    fields: F.PRODUCT,
    includes: {
      images: { relation: 'images', fields: F.PRODUCT_IMAGE, isList: true },
      attributes: {
        relation: 'attributes',
        fields: F.PRODUCT_ATTRIBUTE,
        isList: true,
      },
      inventories: {
        relation: 'inventories',
        fields: F.INVENTORY,
        costFields: F.INVENTORY_COST,
        isList: true,
        branchField: 'branchId',
      },
    },
    getAlways: ['images', 'attributes'],
    webhookIncludes: ['images', 'attributes'],
    activeField: 'isActive',
    search: [
      { field: 'name', insensitive: true },
      { field: 'code', insensitive: true },
    ],
    codeField: 'code',
    sortable: [...BASE_SORT, 'code', 'name'],
  },
  inventories: {
    resource: 'inventories',
    model: 'inventory',
    fields: F.INVENTORY,
    costFields: F.INVENTORY_COST,
    branch: { fields: ['branchId'], restrict: true },
    productFilter: {},
    sortable: [...BASE_SORT],
  },
  orders: {
    resource: 'orders',
    model: 'order',
    fields: F.ORDER,
    includes: {
      details: details('items', F.ORDER_ITEM),
      payments: details('payments', F.ORDER_PAYMENT),
      delivery: one('delivery', F.ORDER_DELIVERY),
    },
    getAlways: ['details', 'payments', 'delivery'],
    webhookIncludes: ['details', 'payments', 'delivery'],
    branch: { fields: ['branchId'], restrict: true },
    customerField: 'customerId',
    status: { field: 'orderStatus', kind: 'string' },
    codeField: 'code',
    businessDate: 'orderDate',
    sortable: [...BASE_SORT, 'code', 'orderDate'],
  },
  invoices: {
    resource: 'invoices',
    model: 'invoice',
    fields: F.INVOICE,
    includes: {
      details: details('details', F.INVOICE_DETAIL),
      payments: details('payments', F.INVOICE_PAYMENT),
      delivery: one('delivery', F.INVOICE_DELIVERY),
    },
    getAlways: ['details', 'payments', 'delivery'],
    webhookIncludes: ['details', 'payments', 'delivery'],
    branch: { fields: ['branchId'], restrict: true },
    customerField: 'customerId',
    status: { field: 'status', kind: 'int' },
    codeField: 'code',
    businessDate: 'purchaseDate',
    sortable: [...BASE_SORT, 'code', 'purchaseDate'],
  },
  'return-orders': {
    resource: 'return-orders',
    model: 'returnOrder',
    fields: F.RETURN_ORDER,
    includes: { details: details('details', F.RETURN_ORDER_DETAIL) },
    getAlways: ['details'],
    webhookIncludes: ['details'],
    branch: { fields: ['branchId'], restrict: true },
    customerField: 'customerId',
    status: { field: 'status', kind: 'int' },
    codeField: 'code',
    businessDate: 'createdAt',
    sortable: [...BASE_SORT, 'code'],
  },
  categories: {
    resource: 'categories',
    model: 'category',
    fields: F.CATEGORY,
    search: [{ field: 'name', insensitive: true }],
    status: { field: 'type', kind: 'string' },
    sortable: [...BASE_SORT, 'name'],
  },
  trademarks: {
    resource: 'trademarks',
    model: 'tradeMark',
    fields: F.TRADEMARK,
    search: [{ field: 'name', insensitive: true }],
    sortable: [...BASE_SORT, 'name'],
  },
  'sale-channels': {
    resource: 'sale-channels',
    model: 'saleChannel',
    fields: F.SALE_CHANNEL,
    activeField: 'isActivate',
    sortable: [...BASE_SORT, 'name'],
  },
  'bank-accounts': {
    resource: 'bank-accounts',
    model: 'bankAccount',
    fields: F.BANK_ACCOUNT,
    search: [
      { field: 'bankName', insensitive: true },
      { field: 'accountHolder', insensitive: true },
    ],
    sortable: [...BASE_SORT],
  },
  users: {
    resource: 'users',
    model: 'user',
    fields: F.USER,
    activeField: 'isActive',
    search: [{ field: 'name', insensitive: true }],
    branch: { fields: ['branchId'], restrict: false },
    sortable: [...BASE_SORT, 'name'],
  },
  suppliers: {
    resource: 'suppliers',
    model: 'supplier',
    fields: F.SUPPLIER,
    activeField: 'isActive',
    search: [
      { field: 'name', insensitive: true },
      { field: 'code', insensitive: true },
      { field: 'contactNumber', insensitive: false },
    ],
    branch: { fields: ['branchId'], restrict: false },
    codeField: 'code',
    sortable: [...BASE_SORT, 'code', 'name'],
  },
  'supplier-groups': {
    resource: 'supplier-groups',
    model: 'supplierGroup',
    fields: F.SUPPLIER_GROUP,
    search: [{ field: 'name', insensitive: true }],
    sortable: [...BASE_SORT, 'name'],
  },
  // ⚠ ĐÓNG BĂNG — đối tác đang dùng.
  'price-books': {
    resource: 'price-books',
    model: 'priceBook',
    fields: F.PRICE_BOOK,
    includes: {
      details: {
        relation: 'priceBookDetails',
        fields: F.PRICE_BOOK_DETAIL,
        isList: true,
      },
    },
    activeField: 'isActive',
    productFilter: { include: 'details' },
    sortable: [...BASE_SORT, 'name'],
  },
  /**
   * Từng dòng giá của bảng giá — để đồng bộ/webhook bắt được lúc giá đổi: sửa giá
   * chỉ ghi vào dòng giá, bảng giá (`price-books`) không đổi `updatedAt`.
   */
  'price-book-details': {
    resource: 'price-book-details',
    model: 'priceBookDetail',
    fields: F.PRICE_BOOK_DETAIL,
    includes: { product: one('product', F.PRICE_BOOK_DETAIL_PRODUCT) },
    webhookIncludes: ['product'],
    activeField: 'isActive',
    productFilter: {},
    filters: { priceBookIds: 'priceBookId' },
    sortable: [...BASE_SORT],
  },
  'purchase-orders': {
    resource: 'purchase-orders',
    model: 'purchaseOrder',
    fields: F.PURCHASE_ORDER,
    includes: { details: details('items', F.PURCHASE_ORDER_ITEM) },
    getAlways: ['details'],
    webhookIncludes: ['details'],
    branch: { fields: ['branchId'], restrict: true },
    status: { field: 'status', kind: 'int' },
    codeField: 'code',
    businessDate: 'purchaseDate',
    sortable: [...BASE_SORT, 'code', 'purchaseDate'],
  },
  transfers: {
    resource: 'transfers',
    model: 'transfer',
    fields: F.TRANSFER,
    costFields: F.TRANSFER_COST,
    includes: {
      details: details('details', F.TRANSFER_DETAIL, {
        costFields: F.TRANSFER_DETAIL_COST,
      }),
    },
    getAlways: ['details'],
    webhookIncludes: ['details'],
    branch: { fields: ['fromBranchId', 'toBranchId'], restrict: true },
    status: { field: 'status', kind: 'int' },
    codeField: 'code',
    businessDate: 'createdAt',
    sortable: [...BASE_SORT, 'code'],
  },
  cashflows: {
    resource: 'cashflows',
    model: 'cashFlow',
    fields: F.CASH_FLOW,
    branch: { fields: ['branchId'], restrict: true },
    status: { field: 'status', kind: 'int' },
    codeField: 'code',
    businessDate: 'transDate',
    sortable: [...BASE_SORT, 'code', 'transDate'],
  },
  surcharges: {
    resource: 'surcharges',
    model: 'surcharge',
    fields: F.SURCHARGE,
    search: [
      { field: 'name', insensitive: true },
      { field: 'code', insensitive: true },
    ],
    codeField: 'code',
    sortable: [...BASE_SORT, 'code', 'name'],
  },
  locations: {
    resource: 'locations',
    model: 'location',
    fields: F.LOCATION,
    search: [
      { field: 'name', insensitive: true },
      { field: 'normalName', insensitive: true },
    ],
    sortable: [...BASE_SORT, 'name'],
  },
  'order-suppliers': {
    resource: 'order-suppliers',
    model: 'orderSupplier',
    fields: F.ORDER_SUPPLIER,
    includes: {
      details: details('items', F.ORDER_SUPPLIER_ITEM),
      payments: details('payments', F.ORDER_SUPPLIER_PAYMENT),
    },
    getAlways: ['details'],
    webhookIncludes: ['details', 'payments'],
    branch: { fields: ['branchId'], restrict: true },
    status: { field: 'status', kind: 'int' },
    codeField: 'code',
    businessDate: 'orderDate',
    sortable: [...BASE_SORT, 'code', 'orderDate'],
  },
  consignments: {
    resource: 'consignments',
    model: 'consignment',
    fields: F.CONSIGNMENT,
    includes: {
      details: details('items', F.CONSIGNMENT_ITEM),
      delivery: one('delivery', F.CONSIGNMENT_DELIVERY),
    },
    getAlways: ['details', 'delivery'],
    webhookIncludes: ['details', 'delivery'],
    branch: { fields: ['branchId'], restrict: true },
    customerField: 'customerId',
    status: { field: 'status', kind: 'int' },
    codeField: 'code',
    businessDate: 'consignDate',
    sortable: [...BASE_SORT, 'code'],
  },
  'supplier-returns': {
    resource: 'supplier-returns',
    model: 'supplierReturn',
    fields: F.SUPPLIER_RETURN,
    includes: { details: details('details', F.SUPPLIER_RETURN_DETAIL) },
    getAlways: ['details'],
    webhookIncludes: ['details'],
    branch: { fields: ['branchId'], restrict: true },
    status: { field: 'status', kind: 'int' },
    codeField: 'code',
    businessDate: 'createdAt',
    sortable: [...BASE_SORT, 'code'],
  },

  // ── Smax / chat (chỉ đọc). Không có cột chi nhánh: client giới hạn chi nhánh
  // vẫn thấy toàn bộ nếu được cấp scope. ─────────────────────────────────────
  leads: {
    resource: 'leads',
    model: 'lead',
    fields: F.LEAD,
    includes: {
      conversations: details('conversations', F.LEAD_CONVERSATION),
      handovers: details('handovers', F.LEAD_HANDOVER),
      'form-submissions': details('formSubmissions', F.LEAD_FORM_SUBMISSION),
    },
    getAlways: ['conversations'],
    webhookIncludes: ['conversations'],
    search: [
      { field: 'name', insensitive: true },
      { field: 'phone', insensitive: false },
    ],
    customerField: 'customerId',
    status: { field: 'status', kind: 'string' },
    businessDate: 'createdAt',
    phoneFields: ['phone', 'phoneNormalized', 'zaloPhone'],
    filters: { pagePids: 'channelPid', userIds: 'salePicId' },
    sortable: [...BASE_SORT, 'name', 'convertedAt'],
  },
  'lead-conversations': {
    resource: 'lead-conversations',
    model: 'leadConversation',
    fields: F.LEAD_CONVERSATION,
    changeField: 'id',
    businessDate: 'createdAt',
    filters: { leadIds: 'leadId', pagePids: 'pagePid', tids: 'tid' },
    sortable: ['createdAt', 'id'],
  },
  'lead-handovers': {
    resource: 'lead-handovers',
    model: 'leadHandover',
    fields: F.LEAD_HANDOVER,
    status: { field: 'status', kind: 'string' },
    businessDate: 'createdAt',
    filters: { leadIds: 'leadId', pagePids: 'pagePid', userIds: 'salePicId' },
    sortable: [...BASE_SORT],
  },
  'lead-forms': {
    resource: 'lead-forms',
    model: 'leadForm',
    fields: F.LEAD_FORM,
    activeField: 'isActive',
    search: [
      { field: 'name', insensitive: true },
      { field: 'title', insensitive: true },
    ],
    codeField: 'slug',
    sortable: [...BASE_SORT, 'name'],
  },
  'lead-form-submissions': {
    resource: 'lead-form-submissions',
    model: 'leadFormSubmission',
    fields: F.LEAD_FORM_SUBMISSION,
    changeField: 'id',
    businessDate: 'createdAt',
    filters: { formIds: 'formId', leadIds: 'leadId' },
    sortable: ['createdAt', 'id'],
  },
  'smax-channels': {
    resource: 'smax-channels',
    model: 'smaxSyncChannel',
    fields: F.SMAX_CHANNEL,
    keyField: 'pagePid',
    noCursor: true,
    search: [{ field: 'name', insensitive: true }],
    codeField: 'pagePid',
    filters: { pagePids: 'pagePid' },
    sortable: ['updatedAt', 'name', 'pagePid'],
  },
  'smax-channel-users': {
    resource: 'smax-channel-users',
    model: 'smaxChannelUser',
    fields: F.SMAX_CHANNEL_USER,
    filters: { pagePids: 'pagePid', userIds: 'userId' },
    sortable: [...BASE_SORT],
  },
  'smax-conversations': {
    resource: 'smax-conversations',
    model: 'smaxThread',
    fields: F.SMAX_CONVERSATION,
    search: [{ field: 'name', insensitive: true }],
    businessDate: 'lastMessageAt',
    filters: { pagePids: 'pagePid', tids: 'tid' },
    sortable: ['updatedAt', 'id', 'lastMessageAt', 'name'],
  },
  'smax-messages': {
    resource: 'smax-messages',
    model: 'smaxMessage',
    fields: F.SMAX_MESSAGE,
    // Đồng bộ nền chèn bù tin cũ sau → theo `id` (thứ tự lưu) mới không sót tin.
    changeField: 'id',
    search: [
      { field: 'text', insensitive: true },
      { field: 'senderName', insensitive: true },
    ],
    businessDate: 'createdAt',
    filters: { pagePids: 'pagePid', tids: 'tid', msgPids: 'msgPid' },
    sortable: ['createdAt', 'id'],
  },
  'smax-conversation-labels': {
    resource: 'smax-conversation-labels',
    model: 'aiThreadLabel',
    fields: F.SMAX_CONVERSATION_LABEL,
    changeField: 'labeledAt',
    businessDate: 'labeledAt',
    filters: { pagePids: 'pagePid', tids: 'tid' },
    sortable: ['labeledAt', 'id'],
  },
  'customer-zalo-contacts': {
    resource: 'customer-zalo-contacts',
    model: 'customerZaloContact',
    fields: F.CUSTOMER_ZALO_CONTACT,
    customerField: 'customerId',
    filters: { pagePids: 'pagePid' },
    sortable: [...BASE_SORT],
  },
  'chat-quick-replies': {
    resource: 'chat-quick-replies',
    model: 'chatQuickReply',
    fields: F.CHAT_QUICK_REPLY,
    search: [
      { field: 'shortcut', insensitive: true },
      { field: 'content', insensitive: true },
    ],
    filters: { userIds: 'ownerId' },
    sortable: [...BASE_SORT, 'shortcut'],
  },
  'customer-reorder-reminders': {
    resource: 'customer-reorder-reminders',
    model: 'customerReorderReminder',
    fields: F.CUSTOMER_REORDER_REMINDER,
    changeField: 'id',
    customerField: 'customerId',
    businessDate: 'sentAt',
    filters: { pagePids: 'pagePid', tids: 'tid', userIds: 'userId' },
    sortable: ['sentAt', 'id'],
  },
  'smax-intel-versions': {
    resource: 'smax-intel-versions',
    model: 'smaxIntelVersion',
    fields: F.SMAX_INTEL_VERSION,
    changeField: 'id',
    status: { field: 'status', kind: 'string' },
    sortable: ['createdAt', 'id'],
  },
  'smax-message-intel': {
    resource: 'smax-message-intel',
    model: 'smaxMessageIntel',
    fields: F.SMAX_MESSAGE_INTEL,
    status: { field: 'status', kind: 'string' },
    businessDate: 'messageAt',
    filters: { pagePids: 'pagePid', tids: 'tid', msgPids: 'msgPid' },
    sortable: [...BASE_SORT, 'messageAt'],
  },
  'smax-intel-reviews': {
    resource: 'smax-intel-reviews',
    model: 'smaxIntelReview',
    fields: F.SMAX_INTEL_REVIEW,
    changeField: 'id',
    businessDate: 'createdAt',
    filters: { msgPids: 'msgPid', userIds: 'reviewerId' },
    sortable: ['createdAt', 'id'],
  },
  'smax-intel-exclusions': {
    resource: 'smax-intel-exclusions',
    model: 'smaxIntelExclusion',
    fields: F.SMAX_INTEL_EXCLUSION,
    changeField: 'id',
    businessDate: 'createdAt',
    filters: { pagePids: 'pagePid', tids: 'tid' },
    sortable: ['createdAt', 'id'],
  },
  'smax-intel-alerts': {
    resource: 'smax-intel-alerts',
    model: 'smaxIntelAlert',
    fields: F.SMAX_INTEL_ALERT,
    changeField: 'id',
    status: { field: 'status', kind: 'string' },
    businessDate: 'messageAt',
    filters: { pagePids: 'pagePid', tids: 'tid', msgPids: 'msgPid' },
    sortable: ['createdAt', 'id', 'messageAt'],
  },
  'smax-intel-runtime': {
    resource: 'smax-intel-runtime',
    model: 'smaxIntelRuntime',
    fields: F.SMAX_INTEL_RUNTIME,
    sortable: ['updatedAt', 'id'],
  },
};

/** Resource có tra theo mã `GET /{resource}/code/{code}`. */
export const CODE_LOOKUP_RESOURCES = (
  Object.values(RESOURCES) as ResourceDef[]
)
  .filter((def) => def.codeField)
  .map((def) => def.resource);
