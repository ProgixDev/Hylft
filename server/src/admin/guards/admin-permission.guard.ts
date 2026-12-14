import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { ADMIN_PERMISSION_KEY } from '../decorators/require-admin-permission.decorator';
import { AdminRecord } from '../decorators/current-admin.decorator';

// Must run after SupabaseJwtGuard (relies on req.user).
@Injectable()
export class AdminPermissionGuard implements CanActivate {
  private readonly supabase: SupabaseClient;

  constructor(
    config: ConfigService,
    private readonly reflector: Reflector,
  ) {
    this.supabase = createClient(
      config.get<string>('SUPABASE_URL')!,
      config.get<string>('SUPABASE_SERVICE_ROLE_KEY')!,
      { auth: { persistSession: false, autoRefreshToken: false } },
    );
  }

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const required = this.reflector.getAllAndOverride<string | undefined>(
      ADMIN_PERMISSION_KEY,
      [ctx.getHandler(), ctx.getClass()],
    );
    const req = ctx.switchToHttp().getRequest();
    const userId: string | undefined = req.user?.id;
    if (!userId) throw new UnauthorizedException('Non authentifié.');

    const { data, error } = await this.supabase
      .from('admins')
      .select(
        'user_id, email, status, role_id, role:admin_roles(id, name, permissions)',
      )
      .eq('user_id', userId)
      .maybeSingle();
    if (error) throw error;

    const admin = data as unknown as AdminRecord | null;
    const permissions = admin?.role?.permissions ?? [];
    const allowed =
      admin?.status === 'active' &&
      (permissions.includes('*') ||
        (!!required && permissions.includes(required)));
    if (!allowed) {
      throw new ForbiddenException(
        "Vous n'avez pas la permission d'effectuer cette action.",
      );
    }

    req.admin = admin;
    return true;
  }
}
