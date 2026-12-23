import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Logger,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RequirePermissions } from '../auth/decorators/permissions.decorator';
import { requestHasPermission } from '../auth/request-permissions';
import { CustomerReorderService } from '../customer-reorder/customer-reorder.service';
import {
  ChatActor,
  MAX_ATTACHMENTS,
  MAX_ATTACHMENT_BYTES,
  SmaxChatService,
} from './smax-chat.service';
import {
  ChatMessagesQueryDto,
  DeliveryBookingActionDto,
  DeliveryBookingDto,
  DeliveryBookingHistoryQueryDto,
  MediaQueryDto,
  CreateZaloContactDto,
  ReactMessageDto,
  RenameThreadDto,
  SkipWaitDto,
  LibraryFilesQueryDto,
  LibraryImportDto,
  LibraryUploadDto,
  LibraryDeleteDto,
  MessageActionDto,
  PassControlBizAIDto,
  FriendActionDto,
  SendChatMessageDto,
  SendThreadMessageDto,
  ThreadMatchQueryDto,
  ThreadQueryDto,
  SharedGroupsQueryDto,
  UpdateZaloContactDto,
  ZaloProfileQueryDto,
  ZaloLookupQueryDto,
} from './dto/smax-chat.dto';

@ApiTags('Smax Chat')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('smax/chat')
export class SmaxChatController {
  private readonly logger = new Logger(SmaxChatController.name);

  constructor(
    private readonly service: SmaxChatService,
    private readonly reorder: CustomerReorderService,
  ) {}

  private actor(req: any): ChatActor {
    return {
      id: req.user.id,
      name: req.user.name,
      canViewOtherStaffData: req.user.canViewOtherStaffData,
      canViewDebt: requestHasPermission(req, 'customers:view_debt'),
      canViewPackingSlips: requestHasPermission(req, 'packing_slips:view'),
      canViewLeads: requestHasPermission(req, 'leads:view'),
      // Chỉ có leads:view (Sale) → chỉ thấy lead giao cho mình
      leadsOwnOnly: !requestHasPermission(req, 'leads:update'),
    };
  }

  // Tải ảnh/tệp Zalo (chỉ host Zalo) — dùng cho "Tải xuống" / chọn nhiều
  @Get('media')
  @RequirePermissions('smax_chat:view')
  async media(@Query() q: MediaQueryDto, @Res() res: any) {
    const { body, contentType } = await this.service.fetchZaloMedia(q.url);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.send(body);
  }

  @Get('channels')
  @RequirePermissions('smax_chat:view')
  channels(@Req() req: any) {
    return this.service.myChannels(req.user.id);
  }

  // Hội thoại chưa gắn khách POS (mở từ "Đang chat gần đây")
  @Get('threads/messages')
  @RequirePermissions('smax_chat:view')
  threadMessages(@Query() q: ThreadQueryDto, @Req() req: any) {
    return this.service.getThreadMessages(req.user.id, q.pagePid, q.tid, q.before);
  }

  @Get('threads/profile')
  @RequirePermissions('smax_chat:view')
  threadProfile(@Query() q: ThreadQueryDto, @Req() req: any) {
    return this.service.getThreadProfile(req.user.id, q.pagePid, q.tid, q.isGroup === 'true');
  }

  @Get('threads/match')
  @RequirePermissions('smax_chat:view')
  threadMatch(@Query() q: ThreadMatchQueryDto, @Req() req: any) {
    return this.service.threadMatch(req.user.id, q.pagePid, q.tid, q.name, q.isGroup === 'true', q.globalId);
  }

  @Post('threads/messages')
  @RequirePermissions('smax_chat:send')
  sendToThread(@Body() dto: SendThreadMessageDto, @Req() req: any) {
    return this.service.sendToThread(this.actor(req), dto);
  }

  // Thả / thu hồi cảm xúc (API nội bộ Smax, cần SMAX_USER_TOKEN)
  @Post('threads/reaction')
  @RequirePermissions('smax_chat:send')
  react(@Body() dto: ReactMessageDto, @Req() req: any) {
    return this.service.reactMessage(this.actor(req), dto);
  }

  // Đổi tên hội thoại Zalo cá nhân (1-1 / nhóm) trên Smax (API nội bộ Smax, cần SMAX_USER_TOKEN)
  @Patch('threads/name')
  @RequirePermissions('smax_chat:send')
  renameThread(@Body() dto: RenameThreadDto, @Req() req: any) {
    return this.service.renameThread(this.actor(req), dto);
  }

  // Bỏ qua cảnh báo "Cần trả lời gấp" (dùng chung mọi người; khách nhắn tin mới thì báo lại)
  @Post('threads/skip-wait')
  @RequirePermissions('smax_chat:send')
  skipWait(@Body() dto: SkipWaitDto, @Req() req: any) {
    return this.service.skipWait(this.actor(req), dto);
  }

  // Hội thoại của kênh đã "Bỏ qua" cảnh báo chờ (client ngoài POS tự tính cảnh báo, dùng chung "Bỏ qua")
  @Get('threads/wait-skips')
  @RequirePermissions('smax_chat:view')
  waitSkips(@Query('pagePid') pagePid: string, @Req() req: any) {
    return this.service.waitSkips(req.user.id, pagePid);
  }

  // Bật Meta Business AI trả lời hội thoại Messenger (API nội bộ Smax, cần SMAX_USER_TOKEN)
  @Post('threads/meta-ai')
  @RequirePermissions('smax_chat:send')
  passControlBizAI(@Body() dto: PassControlBizAIDto, @Req() req: any) {
    return this.service.passControlBizAI(this.actor(req), dto);
  }

  // Thu hồi / xoá phía mình 1 tin (API nội bộ Smax, cần SMAX_USER_TOKEN)
  @Post('threads/message-action')
  @RequirePermissions('smax_chat:send')
  messageAction(@Body() dto: MessageActionDto, @Req() req: any) {
    return this.service.messageAction(this.actor(req), dto);
  }

  // Đặt xe giao hàng: gửi tin vào nhóm Zalo đặt xe qua kênh cố định.
  // Hóa đơn: mọi người dùng đã đăng nhập; đơn đặt hàng: cần orders:update.
  @Get('delivery-booking')
  deliveryBookingTarget() {
    return this.service.deliveryBookingTarget();
  }

  @Get('delivery-booking/senders')
  deliveryBookingSenders(
    @Query('branchId', ParseIntPipe) branchId: number,
    @Req() req: any,
  ) {
    return this.service.deliveryBookingSenders(branchId, req.user?.id);
  }

  // Hóa đơn: mọi người dùng; đơn đặt hàng: orders:update
  @Post('delivery-booking')
  bookDelivery(@Body() dto: DeliveryBookingDto, @Req() req: any) {
    const isOrder = !!(dto.orderIds?.length || dto.orderId);
    if (isOrder && !requestHasPermission(req, 'orders:update')) {
      throw new ForbiddenException(
        'Bạn không có quyền thực hiện thao tác này. Cần quyền: orders:update',
      );
    }
    return this.service.bookDelivery(this.actor(req), dto);
  }

  // Lịch sử tin đặt xe của 1 hóa đơn (mọi người dùng) / đơn đặt hàng (orders:view)
  @Get('delivery-booking/history')
  deliveryBookingHistory(
    @Query() query: DeliveryBookingHistoryQueryDto,
    @Req() req: any,
  ) {
    if (query.orderId && !requestHasPermission(req, 'orders:view')) {
      throw new ForbiddenException(
        'Bạn không có quyền thực hiện thao tác này. Cần quyền: orders:view',
      );
    }
    return this.service.deliveryBookingHistory(query);
  }

  // Thu hồi tin đặt xe trong nhóm Zalo (tin của đơn đặt hàng: cần orders:update)
  @Post('delivery-booking/:logId/recall')
  recallDeliveryBooking(
    @Param('logId', ParseIntPipe) logId: number,
    @Body() dto: DeliveryBookingActionDto,
    @Req() req: any,
  ) {
    return this.service.recallDeliveryBooking(this.actor(req), logId, {
      confirmed: dto.confirmed,
      canOrders: requestHasPermission(req, 'orders:update'),
    });
  }

  // Sửa tin đặt xe = thu hồi tin cũ + gửi tin mới (thu hồi lỗi → không gửi tin mới)
  @Post('delivery-booking/:logId/edit')
  editDeliveryBooking(
    @Param('logId', ParseIntPipe) logId: number,
    @Body() dto: DeliveryBookingDto,
    @Req() req: any,
  ) {
    return this.service.editDeliveryBooking(this.actor(req), logId, dto, {
      canOrders: requestHasPermission(req, 'orders:update'),
    });
  }

  // Gửi lại đúng nội dung tin đặt xe vào nhóm Zalo
  @Post('delivery-booking/:logId/resend')
  resendDeliveryBooking(
    @Param('logId', ParseIntPipe) logId: number,
    @Body() dto: DeliveryBookingActionDto,
    @Req() req: any,
  ) {
    return this.service.resendDeliveryBooking(this.actor(req), logId, {
      confirmed: dto.confirmed,
      canOrders: requestHasPermission(req, 'orders:update'),
    });
  }

  @Get('recent')
  @RequirePermissions('smax_chat:view')
  recent(
    @Req() req: any,
    @Query('pagePid') pagePid?: string,
    @Query('limit') limit?: string,
    @Query('q') q?: string,
    @Query('fresh') fresh?: string,
  ) {
    return this.service.recentChats(
      req.user.id,
      pagePid || undefined,
      Number(limit) || undefined,
      q || undefined,
      fresh === '1',
    );
  }

  @Get('customers/:id/context')
  @RequirePermissions('smax_chat:view')
  getContext(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    return this.service.getContext(id, this.actor(req));
  }

  @Get('customers/:id/messages')
  @RequirePermissions('smax_chat:view')
  getMessages(
    @Param('id', ParseIntPipe) id: number,
    @Query() query: ChatMessagesQueryDto,
    @Req() req: any,
  ) {
    return this.service.getMessages(
      id,
      this.actor(req),
      query.pagePid,
      query.contactId,
      query.before,
    );
  }

  @Post('attachments')
  @RequirePermissions('smax_chat:send')
  @UseInterceptors(
    FilesInterceptor('files', MAX_ATTACHMENTS, {
      storage: memoryStorage(),
      limits: { fileSize: MAX_ATTACHMENT_BYTES },
    }),
  )
  uploadAttachments(@UploadedFiles() files: Express.Multer.File[]) {
    return this.service.uploadAttachments(files);
  }

  @Get('library/albums')
  @RequirePermissions('smax_chat:send')
  libraryAlbums() {
    return this.service.libraryAlbums();
  }

  @Get('library/files')
  @RequirePermissions('smax_chat:send')
  libraryFiles(@Query() query: LibraryFilesQueryDto) {
    return this.service.libraryFiles(query);
  }

  /** Tải tệp lên Thư viện Smax (vào album đang xem nếu có). */
  @Post('library/files')
  @RequirePermissions('smax_chat:manage_library')
  @UseInterceptors(
    FilesInterceptor('files', MAX_ATTACHMENTS, {
      storage: memoryStorage(),
      limits: { fileSize: MAX_ATTACHMENT_BYTES },
    }),
  )
  libraryUpload(
    @UploadedFiles() files: Express.Multer.File[],
    @Body() dto: LibraryUploadDto,
    @Req() req: any,
  ) {
    return this.service.libraryUpload(this.actor(req), files, dto.albumId || undefined);
  }

  /** Xoá tệp khỏi Thư viện Smax. */
  @Delete('library/files')
  @RequirePermissions('smax_chat:manage_library')
  libraryDelete(@Body() dto: LibraryDeleteDto, @Req() req: any) {
    return this.service.libraryDelete(this.actor(req), dto.files);
  }

  /** Tệp chọn từ Thư viện Smax → tệp đính kèm (như tải lên). */
  @Post('library/import')
  @RequirePermissions('smax_chat:send')
  importLibrary(@Body() dto: LibraryImportDto) {
    return this.service.importLibraryFiles(dto.items);
  }

  /** PDF công bố sản phẩm để gửi kèm tin. */
  @Get('publications')
  @RequirePermissions('smax_chat:send', 'products:view_publication')
  publications() {
    return this.service.publications();
  }

  /** PDF công bố đã chọn → tệp đính kèm (như tải lên). */
  @Post('publications/:id/attach')
  @RequirePermissions('smax_chat:send', 'products:view_publication')
  attachPublication(@Param('id', ParseIntPipe) id: number) {
    return this.service.attachPublication(id);
  }

  @Get('customers/:id/zalo-profile')
  @RequirePermissions('smax_chat:view')
  zaloProfile(
    @Param('id', ParseIntPipe) id: number,
    @Query() query: ZaloProfileQueryDto,
    @Req() req: any,
  ) {
    return this.service.getZaloProfile(id, req.user.id, query.pagePid, query.contactId);
  }

  @Post('customers/:id/friend')
  @RequirePermissions('smax_chat:send')
  friendAction(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: FriendActionDto,
    @Req() req: any,
  ) {
    return this.service.friendAction(id, this.actor(req), dto);
  }

  @Post('customers/:id/messages')
  @RequirePermissions('smax_chat:send')
  async send(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SendChatMessageDto,
    @Req() req: any,
  ) {
    const { purpose, ...content } = dto;
    const actor = this.actor(req);
    const result = await this.service.sendMessage(id, actor, content);
    if (purpose === 'reorder')
      await this.reorder
        .markReminded(actor, id, { channel: 'pos_chat', pagePid: dto.pagePid })
        .catch((e: unknown) =>
          this.logger.warn(`Không ghi được lần nhắc đặt lại khách ${id}: ${String(e)}`),
        );
    return result;
  }

  @Get('customers/:id/payment-info')
  @RequirePermissions('smax_chat:view')
  paymentInfo(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    return this.service.getPaymentInfo(id, this.actor(req));
  }

  @Get('customers/:id/shared-groups')
  @RequirePermissions('smax_chat:view')
  sharedGroups(
    @Param('id', ParseIntPipe) id: number,
    @Query() query: SharedGroupsQueryDto,
    @Req() req: any,
  ) {
    return this.service.scanSharedGroups(
      id,
      req.user.id,
      query.pagePid,
      query.refresh === 'true',
    );
  }

  @Post('customers/:id/contacts')
  @RequirePermissions('smax_chat:manage_contacts')
  createContact(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CreateZaloContactDto,
    @Req() req: any,
  ) {
    return this.service.createContact(id, this.actor(req), dto);
  }

  @Patch('customers/:id/contacts/:contactId')
  @RequirePermissions('smax_chat:manage_contacts')
  updateContact(
    @Param('id', ParseIntPipe) id: number,
    @Param('contactId', ParseIntPipe) contactId: number,
    @Body() dto: UpdateZaloContactDto,
  ) {
    return this.service.updateContact(id, contactId, dto);
  }

  @Delete('customers/:id/contacts/:contactId')
  @RequirePermissions('smax_chat:manage_contacts')
  deleteContact(
    @Param('id', ParseIntPipe) id: number,
    @Param('contactId', ParseIntPipe) contactId: number,
  ) {
    return this.service.deleteContact(id, contactId);
  }

  @Get('zalo-lookup')
  @RequirePermissions('smax_chat:manage_contacts')
  lookup(@Query() query: ZaloLookupQueryDto, @Req() req: any) {
    return this.service.lookupByPhone(req.user.id, query.pagePid, query.phone);
  }
}
