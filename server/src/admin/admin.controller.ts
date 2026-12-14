import {
  Body,
  Controller,
  Delete,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { SupabaseJwtGuard } from '../auth/guards/supabase-jwt.guard';
import {
  AuthUser,
  CurrentUser,
} from '../auth/decorators/current-user.decorator';
import { AdminPermissionGuard } from './guards/admin-permission.guard';
import { RequireAdminPermission } from './decorators/require-admin-permission.decorator';
import { AdminService } from './admin.service';
import { BanUserDto } from './dto/ban-user.dto';
import { InviteAdminDto } from './dto/invite-admin.dto';
import { UpdateAdminDto } from './dto/update-admin.dto';

@Controller('admin')
@UseGuards(SupabaseJwtGuard, AdminPermissionGuard)
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  @Post('users/:id/ban')
  @RequireAdminPermission('users.manage')
  ban(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: BanUserDto,
  ) {
    return this.admin.setBanned(user, id, dto.banned);
  }

  @Post('users/:id/reset-password')
  @RequireAdminPermission('users.manage')
  resetPassword(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.admin.resetPassword(user, id);
  }

  @Delete('users/:id')
  @RequireAdminPermission('users.delete')
  deleteUser(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.admin.deleteUser(user, id);
  }

  @Post('team/invite')
  @RequireAdminPermission('team.manage')
  invite(@CurrentUser() user: AuthUser, @Body() dto: InviteAdminDto) {
    return this.admin.invite(user, dto);
  }

  @Patch('team/:userId')
  @RequireAdminPermission('team.manage')
  updateMember(
    @CurrentUser() user: AuthUser,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: UpdateAdminDto,
  ) {
    return this.admin.updateMember(user, userId, dto);
  }

  @Delete('team/:userId')
  @RequireAdminPermission('team.manage')
  removeMember(
    @CurrentUser() user: AuthUser,
    @Param('userId', ParseUUIDPipe) userId: string,
  ) {
    return this.admin.removeMember(user, userId);
  }
}
