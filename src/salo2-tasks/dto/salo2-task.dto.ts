import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  CONVERSATION_KEY_RE,
  DUE_FILTERS,
  GLOBAL_ID_RE,
  SORTS,
  TABS,
} from '../salo2-tasks.util';

/** Một người trong việc: mã chung Zalo + tên hiển thị lúc giao (máy chủ không biết tên Zalo). */
export class TaskPersonDto {
  @IsString()
  @Matches(GLOBAL_ID_RE)
  globalId: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  name?: string;
}

export class TaskAttachmentDto {
  @IsString()
  @MaxLength(300)
  name: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  url?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  size?: number;

  /** image | video | file */
  @IsOptional()
  @IsString()
  @MaxLength(20)
  kind?: string;
}

export class CreateSalo2TaskDto {
  @IsString()
  @Matches(CONVERSATION_KEY_RE)
  conversationKey: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  conversationName?: string;

  @IsOptional()
  @IsBoolean()
  isGroup?: boolean;

  /** msgId Zalo của tin được giao (không có khi giao việc từ sidebar). */
  @IsOptional()
  @IsString()
  @Matches(/^\d{1,40}$/)
  sourceMsgId?: string;

  @IsOptional()
  @IsDateString()
  sourceMsgTs?: string;

  @IsString()
  @MaxLength(300)
  @Matches(/\S/)
  title: string;

  @IsOptional()
  @IsString()
  @MaxLength(20000)
  content?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => TaskAttachmentDto)
  attachments?: TaskAttachmentDto[];

  /** Tên người giao (tên Zalo của người gọi). */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  giverName?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => TaskPersonDto)
  assignees: TaskPersonDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => TaskPersonDto)
  followers?: TaskPersonDto[];

  /** Thời hạn (ISO, đến từng phút); bỏ trống = không thời hạn. */
  @IsOptional()
  @IsDateString()
  deadline?: string;
}

export class TaskActorDto {
  /** Tên người thao tác (tên Zalo) — hiện trong lịch sử / thẻ thông báo. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  actorName?: string;
}

export class TaskProgressDto extends TaskActorDto {
  @IsString()
  @MaxLength(2000)
  @Matches(/\S/)
  text: string;
}

export class TaskRemindDto extends TaskActorDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class ListSalo2TasksQueryDto {
  @IsOptional()
  @IsIn(TABS)
  tab?: (typeof TABS)[number];

  /** doing | overdue | done; nhiều giá trị cách nhau dấu phẩy. */
  @IsOptional()
  @IsString()
  @Matches(/^(doing|overdue|done)(,(doing|overdue|done))*$/)
  status?: string;

  /** Lọc người giao (globalId). */
  @IsOptional()
  @IsString()
  @Matches(GLOBAL_ID_RE)
  giver?: string;

  /** Lọc người nhận (globalId). */
  @IsOptional()
  @IsString()
  @Matches(GLOBAL_ID_RE)
  assignee?: string;

  @IsOptional()
  @IsIn(DUE_FILTERS)
  due?: (typeof DUE_FILTERS)[number];

  /** Với due=range: `YYYY-MM-DD` theo giờ Việt Nam (gồm cả 2 đầu). */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  from?: string;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  to?: string;

  @IsOptional()
  @IsIn(SORTS)
  sort?: (typeof SORTS)[number];

  /** Tìm theo tiêu đề, nội dung, hội thoại, tên người (không phân biệt dấu). */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @IsOptional()
  @IsString()
  @Matches(CONVERSATION_KEY_RE)
  conversationKey?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  pageSize?: number;
}

export class Salo2TaskStatsQueryDto {
  @IsOptional()
  @IsIn(TABS)
  tab?: (typeof TABS)[number];

  /** Theo ngày giao: 7 / 30 ngày gần nhất hoặc tất cả. */
  @IsOptional()
  @IsIn(['7', '30', 'all'])
  period?: '7' | '30' | 'all';
}

export class AssignableQueryDto {
  @IsArray()
  @ArrayMaxSize(500)
  @IsString({ each: true })
  @Matches(GLOBAL_ID_RE, { each: true })
  globalIds: string[];
}

export class ConversationTasksQueryDto {
  /** Chỉ lấy sự kiện có id lớn hơn (tải tiếp sau realtime). */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  afterEventId?: number;
}
