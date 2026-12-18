import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class ChatMessagesQueryDto {
  @IsString()
  @IsNotEmpty()
  pagePid: string;

  @Type(() => Number)
  @IsInt()
  contactId: number;

  @IsOptional()
  @IsString()
  before?: string;
}

export class ChatAttachmentDto {
  @IsString()
  @IsNotEmpty()
  path: string;

  @IsIn(['image', 'video', 'file'])
  kind: 'image' | 'video' | 'file';

  @IsString()
  @MaxLength(255)
  name: string;
}

export class ForwardMediaDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  url: string;

  @IsIn(['image', 'file'])
  kind: 'image' | 'file';
}

/** Tag thành viên nhóm Zalo: "@Tên" ở vị trí pos (độ dài len, gồm "@") trong text. */
export class ChatMentionDto {
  @IsString()
  @Matches(/^\d{3,25}$/)
  uid: string;

  @IsInt()
  @Min(0)
  pos: number;

  @IsInt()
  @Min(2)
  len: number;
}

export class SendChatMessageDto {
  @IsString()
  @IsNotEmpty()
  pagePid: string;

  @IsInt()
  contactId: number;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  text?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => ChatAttachmentDto)
  attachments?: ChatAttachmentDto[];

  @IsOptional()
  @IsString()
  @MaxLength(500)
  qrImageUrl?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsInt({ each: true })
  productImageIds?: number[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsInt({ each: true })
  packingSlipImageIds?: number[];

  @IsOptional()
  @IsBoolean()
  imagesFirst?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(10)
  stickerId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  replyToPid?: string;

  /** Tin nhắc khách đặt lại (AI soạn từ báo cáo Nhắc khách đặt hàng) → ghi nhận đã nhắc khi gửi thành công. */
  @IsOptional()
  @IsIn(['reorder'])
  purpose?: 'reorder';

  // Tag thành viên (chỉ nhóm Zalo cá nhân)
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => ChatMentionDto)
  mentions?: ChatMentionDto[];

  // Messenger: gửi kèm thẻ HUMAN_AGENT → lấy lại quyền trả lời từ Meta Business AI
  @IsOptional()
  @IsBoolean()
  humanAgent?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => ForwardMediaDto)
  forwardMedia?: ForwardMediaDto[];

  @IsOptional()
  @IsBoolean()
  confirmed?: boolean;
}

export class CreateZaloContactDto {
  @IsIn(['user', 'group'])
  kind: 'user' | 'group';

  // Số Zalo (Zalo cá nhân) hoặc tid hội thoại kênh khác (fb…, zl…, sp…) — khi đó cần pagePid
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  zaloId: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  pagePid?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  name?: string;

  /**
   * "Gắn thêm khách" từ 1 hội thoại Zalo cá nhân (nhiều khách dùng chung 1 số Zalo): khách đã có số Zalo KHÁC trên
   * cùng kênh thì báo lỗi thay vì thay số đó (mặc định — ⚙ ID Zalo của khách — vẫn thay).
   */
  @IsOptional()
  @IsBoolean()
  keepExisting?: boolean;

  // Mã chung Zalo (globalId) của người / nhóm — để tài khoản Zalo khác cũng thấy liên kết này (Salo2 gửi)
  @IsOptional()
  @Matches(/^[A-Za-z0-9]{16,64}$/)
  globalId?: string;
}

export class UpdateZaloContactDto {
  @IsOptional()
  @IsString()
  @MaxLength(255)
  name?: string;
}

export class ZaloLookupQueryDto {
  @IsString()
  @IsNotEmpty()
  pagePid: string;

  @IsString()
  @IsNotEmpty()
  phone: string;
}

export class SharedGroupsQueryDto {
  @IsString()
  @IsNotEmpty()
  pagePid: string;

  @IsOptional()
  @IsIn(['true', 'false'])
  refresh?: string;
}

export class ZaloProfileQueryDto {
  @IsString()
  @IsNotEmpty()
  pagePid: string;

  @Type(() => Number)
  @IsInt()
  contactId: number;
}

export class FriendActionDto {
  @IsString()
  @IsNotEmpty()
  pagePid: string;

  @IsInt()
  contactId: number;

  @IsIn(['request', 'accept', 'undo'])
  action: 'request' | 'accept' | 'undo';

  @IsOptional()
  @IsString()
  @MaxLength(150)
  message?: string;
}

export class SendThreadMessageDto {
  @IsString()
  @IsNotEmpty()
  pagePid: string;

  @IsString()
  @IsNotEmpty()
  tid: string;

  @IsOptional()
  @IsBoolean()
  isGroup?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  text?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => ChatAttachmentDto)
  attachments?: ChatAttachmentDto[];

  @IsOptional()
  @IsString()
  @MaxLength(500)
  qrImageUrl?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsInt({ each: true })
  productImageIds?: number[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsInt({ each: true })
  packingSlipImageIds?: number[];

  @IsOptional()
  @IsBoolean()
  imagesFirst?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(10)
  stickerId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  replyToPid?: string;

  // Tag thành viên (chỉ nhóm Zalo cá nhân)
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => ChatMentionDto)
  mentions?: ChatMentionDto[];

  // Messenger: gửi kèm thẻ HUMAN_AGENT → lấy lại quyền trả lời từ Meta Business AI
  @IsOptional()
  @IsBoolean()
  humanAgent?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => ForwardMediaDto)
  forwardMedia?: ForwardMediaDto[];

  @IsOptional()
  @IsBoolean()
  confirmed?: boolean;
}

export class ReactMessageDto {
  @IsString()
  @IsNotEmpty()
  pagePid: string;

  @IsString()
  @IsNotEmpty()
  tid: string;

  // pid tin nhắn ("zlw" + id Zalo)
  @IsString()
  @IsNotEmpty()
  pid: string;

  @IsIn(['NONE', 'LIKE', 'HEART', 'HAHA', 'WOW', 'CRY', 'ANGRY'])
  reaction: string;

  @IsOptional()
  @IsBoolean()
  confirmed?: boolean;
}

export class RenameThreadDto {
  @IsString()
  @IsNotEmpty()
  pagePid: string;

  @IsString()
  @IsNotEmpty()
  tid: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name: string;
}

/** Bỏ qua cảnh báo "Cần trả lời gấp" cho tin khách hiện tại (`since` = lúc khách nhắn tin đó). */
export class SkipWaitDto {
  @IsString()
  @IsNotEmpty()
  pagePid: string;

  @IsString()
  @IsNotEmpty()
  tid: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  since: string;
}

export class PassControlBizAIDto {
  @IsString()
  @IsNotEmpty()
  pagePid: string;

  @IsString()
  @IsNotEmpty()
  tid: string;

  @IsOptional()
  @IsBoolean()
  confirmed?: boolean;
}

export class MessageActionDto {
  @IsString()
  @IsNotEmpty()
  pagePid: string;

  @IsString()
  @IsNotEmpty()
  tid: string;

  // pid tin nhắn ("zlw" + id Zalo)
  @IsString()
  @IsNotEmpty()
  pid: string;

  // recall = thu hồi cả 2 phía; delete = xoá phía mình
  @IsIn(['recall', 'delete'])
  action: 'recall' | 'delete';

  @IsOptional()
  @IsBoolean()
  confirmed?: boolean;
}

export class ThreadQueryDto {
  @IsString()
  @IsNotEmpty()
  pagePid: string;

  @IsString()
  @IsNotEmpty()
  tid: string;

  @IsOptional()
  @IsString()
  before?: string;

  @IsOptional()
  @IsIn(['true', 'false'])
  isGroup?: string;
}

/** Tra khách POS của 1 hội thoại (client chat ngoài POS, vd app Olaz). */
export class ThreadMatchQueryDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  pagePid: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  tid: string;

  // Tên hội thoại: tự gắn / gợi ý khách theo mã KH… hoặc tên (như danh sách chat POS)
  @IsOptional()
  @IsString()
  @MaxLength(255)
  name?: string;

  @IsOptional()
  @IsIn(['true', 'false'])
  isGroup?: string;

  // Mã chung Zalo (globalId) của người / nhóm: khớp liên kết đã gắn từ tài khoản Zalo khác (Salo2 gửi)
  @IsOptional()
  @Matches(/^[A-Za-z0-9]{16,64}$/)
  globalId?: string;
}

export class MediaQueryDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  url: string;
}

export class DeliveryBookingDto {
  // 1 hóa đơn (cũ) hoặc nhiều hóa đơn gộp 1 tin (người nhận 1, 2…)
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  invoiceId?: number;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @Type(() => Number)
  @IsInt({ each: true })
  invoiceIds?: number[];

  // Phiếu ký gửi: gộp được chung tin với hóa đơn
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @Type(() => Number)
  @IsInt({ each: true })
  consignmentIds?: number[];

  // Đặt xe từ đơn đặt hàng (không gộp chung với hóa đơn trong 1 tin)
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  orderId?: number;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @Type(() => Number)
  @IsInt({ each: true })
  orderIds?: number[];

  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  text: string;

  @IsOptional()
  @IsBoolean()
  confirmed?: boolean;
}

/** Lịch sử tin đặt xe của 1 hóa đơn hoặc 1 đơn đặt hàng. */
export class DeliveryBookingHistoryQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  invoiceId?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  consignmentId?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  orderId?: number;
}

/** Thu hồi / gửi lại 1 tin đặt xe đã gửi. */
export class DeliveryBookingActionDto {
  @IsOptional()
  @IsBoolean()
  confirmed?: boolean;
}

export class LibraryFilesQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  albumId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  keyword?: string;

  @IsOptional()
  @IsIn(['image', 'video'])
  type?: 'image' | 'video';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  cursor?: number;
}

export class LibraryImportItemDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  url: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  name: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  mime?: string;
}

export class LibraryImportDto {
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => LibraryImportItemDto)
  items: LibraryImportItemDto[];
}

export class LibraryUploadDto {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  albumId?: string;
}

export class LibraryDeleteItemDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  id: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  name?: string;
}

export class LibraryDeleteDto {
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => LibraryDeleteItemDto)
  files: LibraryDeleteItemDto[];
}
