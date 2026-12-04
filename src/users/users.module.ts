import { Module } from '@nestjs/common';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';
import { AuditLogsModule } from 'src/audit-logs/audit-logs.module';
import { LarkSyncModule } from '../lark-sync/lark-sync.module';
import { LarkAvatarSyncService } from './lark-avatar-sync.service';

@Module({
  imports: [AuditLogsModule, LarkSyncModule],
  controllers: [UsersController],
  providers: [UsersService, LarkAvatarSyncService],
  exports: [UsersService],
})
export class UsersModule {}
