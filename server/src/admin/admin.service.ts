import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createClient, SupabaseClient, User } from '@supabase/supabase-js';
import { AuthUser } from '../auth/decorators/current-user.decorator';
import { InviteAdminDto } from './dto/invite-admin.dto';
import { UpdateAdminDto } from './dto/update-admin.dto';

type AdminRole = { id: string; name: string; permissions: string[] };
type AdminRow = {
  user_id: string;
  email: string | null;
  role_id: string;
  status: 'invited' | 'active' | 'disabled';
  role: AdminRole | null;
};

const ADMIN_SELECT =
  'user_id, email, role_id, status, invited_by, created_at, updated_at, role:admin_roles(id, name, permissions)';

@Injectable()
export class AdminService {
  private supabase: SupabaseClient;
  private adminAppUrl?: string;

  constructor(config: ConfigService) {
    this.supabase = createClient(
      config.get<string>('SUPABASE_URL')!,
      config.get<string>('SUPABASE_SERVICE_ROLE_KEY')!,
      { auth: { persistSession: false, autoRefreshToken: false } },
    );
    this.adminAppUrl =
      config.get<string>('ADMIN_APP_URL')?.replace(/\/+$/, '') || undefined;
  }

  // ── App users ────────────────────────────────────────────────────────────

  async setBanned(actor: AuthUser, userId: string, banned: boolean) {
    if (userId === actor.id) {
      throw new BadRequestException(
        'Vous ne pouvez pas vous bannir vous-même.',
      );
    }
    const target = await this.getAuthUser(userId);

    const { error } = await this.supabase.auth.admin.updateUserById(userId, {
      ban_duration: banned ? '876000h' : 'none',
    });
    if (error) throw error;

    await this.audit(
      actor,
      banned ? 'user.ban' : 'user.unban',
      'user',
      userId,
      {
        email: target.email ?? null,
      },
    );
    return { ok: true, banned };
  }

  async resetPassword(actor: AuthUser, userId: string) {
    const target = await this.getAuthUser(userId);
    if (!target.email) {
      throw new BadRequestException(
        "Cet utilisateur n'a pas d'adresse e-mail.",
      );
    }

    const { error } = await this.supabase.auth.resetPasswordForEmail(
      target.email,
    );
    if (error) throw error;

    await this.audit(actor, 'user.reset_password', 'user', userId, {
      email: target.email,
    });
    return { ok: true };
  }

  async deleteUser(actor: AuthUser, userId: string) {
    if (userId === actor.id) {
      throw new BadRequestException(
        'Vous ne pouvez pas vous supprimer vous-même.',
      );
    }
    const target = await this.getAuthUser(userId);

    const member = await this.findMember(userId);
    if (member) {
      throw new ConflictException(
        "Cet utilisateur est membre de l'équipe. Retirez d'abord son accès administrateur.",
      );
    }

    const { error } = await this.supabase.auth.admin.deleteUser(userId);
    if (error) throw error;

    await this.audit(actor, 'user.delete', 'user', userId, {
      email: target.email ?? null,
    });
    return { ok: true };
  }

  // ── Team ─────────────────────────────────────────────────────────────────

  async invite(actor: AuthUser, dto: InviteAdminDto) {
    const email = dto.email.trim().toLowerCase();
    const role = await this.getRole(dto.role_id);

    let userId: string;
    let status: 'invited' | 'active';

    const { data, error } = await this.supabase.auth.admin.inviteUserByEmail(
      email,
      this.adminAppUrl
        ? { redirectTo: `${this.adminAppUrl}/accept-invite` }
        : undefined,
    );
    if (!error && data?.user) {
      userId = data.user.id;
      status = 'invited';
    } else if (error && this.isAlreadyRegistered(error)) {
      const existing = await this.findAuthUserByEmail(email);
      if (!existing) {
        throw new NotFoundException('Utilisateur introuvable.');
      }
      userId = existing.id;
      status = 'active';
    } else {
      throw (
        error ?? new BadRequestException("Impossible d'envoyer l'invitation.")
      );
    }

    if (await this.findMember(userId)) {
      throw new ConflictException(
        "Cet utilisateur fait déjà partie de l'équipe.",
      );
    }

    const { data: row, error: insertError } = await this.supabase
      .from('admins')
      .insert({
        user_id: userId,
        email,
        role_id: role.id,
        status,
        invited_by: actor.id,
      })
      .select(ADMIN_SELECT)
      .single();
    if (insertError) {
      if (insertError.code === '23505') {
        throw new ConflictException(
          "Cet utilisateur fait déjà partie de l'équipe.",
        );
      }
      throw insertError;
    }

    await this.audit(actor, 'team.invite', 'admin', userId, {
      email,
      role_id: role.id,
      role_name: role.name,
      status,
    });
    return row;
  }

  async updateMember(actor: AuthUser, userId: string, dto: UpdateAdminDto) {
    if (userId === actor.id) {
      throw new BadRequestException(
        'Vous ne pouvez pas modifier votre propre accès.',
      );
    }
    if (dto.role_id === undefined && dto.status === undefined) {
      throw new BadRequestException('Aucune modification fournie.');
    }

    const member = await this.getMember(userId);
    const nextRole = dto.role_id
      ? await this.getRole(dto.role_id)
      : member.role;
    const nextStatus = dto.status ?? member.status;

    if (
      this.isActiveSuperAdmin(member.status, member.role) &&
      !this.isActiveSuperAdmin(nextStatus, nextRole)
    ) {
      await this.assertAnotherSuperAdmin(userId);
    }

    const patch: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };
    if (dto.role_id) patch.role_id = dto.role_id;
    if (dto.status) patch.status = dto.status;

    const { data, error } = await this.supabase
      .from('admins')
      .update(patch)
      .eq('user_id', userId)
      .select(ADMIN_SELECT)
      .single();
    if (error) throw error;

    await this.audit(actor, 'team.update', 'admin', userId, {
      email: member.email,
      from: {
        role_id: member.role_id,
        role_name: member.role?.name,
        status: member.status,
      },
      to: {
        role_id: nextRole?.id,
        role_name: nextRole?.name,
        status: nextStatus,
      },
    });
    return data;
  }

  async removeMember(actor: AuthUser, userId: string) {
    if (userId === actor.id) {
      throw new BadRequestException(
        'Vous ne pouvez pas retirer votre propre accès.',
      );
    }
    const member = await this.getMember(userId);

    if (this.isActiveSuperAdmin(member.status, member.role)) {
      await this.assertAnotherSuperAdmin(userId);
    }

    const { error } = await this.supabase
      .from('admins')
      .delete()
      .eq('user_id', userId);
    if (error) throw error;

    await this.audit(actor, 'team.remove', 'admin', userId, {
      email: member.email,
      role_id: member.role_id,
      role_name: member.role?.name,
      status: member.status,
    });
    return { ok: true };
  }

  // ── Helpers ──────────────────────────────────────────────────────────────

  private async getAuthUser(userId: string): Promise<User> {
    const { data, error } = await this.supabase.auth.admin.getUserById(userId);
    if (error || !data?.user) {
      throw new NotFoundException('Utilisateur introuvable.');
    }
    return data.user;
  }

  private async findAuthUserByEmail(email: string): Promise<User | null> {
    const perPage = 1000;
    for (let page = 1; ; page++) {
      const { data, error } = await this.supabase.auth.admin.listUsers({
        page,
        perPage,
      });
      if (error) throw error;
      const users = data?.users ?? [];
      const match = users.find((u) => u.email?.toLowerCase() === email);
      if (match) return match;
      if (users.length < perPage) return null;
    }
  }

  private isAlreadyRegistered(error: { message?: string; code?: string }) {
    return (
      error.code === 'email_exists' ||
      /already (been )?(registered|exists)/i.test(error.message ?? '')
    );
  }

  private async getRole(roleId: string): Promise<AdminRole> {
    const { data, error } = await this.supabase
      .from('admin_roles')
      .select('id, name, permissions')
      .eq('id', roleId)
      .maybeSingle();
    if (error) throw error;
    if (!data) throw new NotFoundException('Rôle introuvable.');
    return data as AdminRole;
  }

  private async findMember(userId: string): Promise<AdminRow | null> {
    const { data, error } = await this.supabase
      .from('admins')
      .select(
        'user_id, email, role_id, status, role:admin_roles(id, name, permissions)',
      )
      .eq('user_id', userId)
      .maybeSingle();
    if (error) throw error;
    return data as unknown as AdminRow | null;
  }

  private async getMember(userId: string): Promise<AdminRow> {
    const member = await this.findMember(userId);
    if (!member) throw new NotFoundException("Membre de l'équipe introuvable.");
    return member;
  }

  private isActiveSuperAdmin(status: string, role: AdminRole | null) {
    return status === 'active' && !!role?.permissions?.includes('*');
  }

  // Keeps at least one active Super Admin besides `excludeUserId`
  private async assertAnotherSuperAdmin(excludeUserId: string) {
    const { data: roles, error: rolesError } = await this.supabase
      .from('admin_roles')
      .select('id')
      .contains('permissions', ['*']);
    if (rolesError) throw rolesError;
    const roleIds = (roles ?? []).map((r: { id: string }) => r.id);

    let count = 0;
    if (roleIds.length > 0) {
      const { count: c, error } = await this.supabase
        .from('admins')
        .select('user_id', { count: 'exact', head: true })
        .eq('status', 'active')
        .in('role_id', roleIds)
        .neq('user_id', excludeUserId);
      if (error) throw error;
      count = c ?? 0;
    }

    if (count === 0) {
      throw new BadRequestException(
        'Il doit rester au moins un Super Admin actif.',
      );
    }
  }

  private async audit(
    actor: AuthUser,
    action: string,
    targetType: string,
    targetId: string,
    details: Record<string, unknown>,
  ) {
    const { error } = await this.supabase.from('admin_audit_log').insert({
      actor_id: actor.id,
      actor_email: actor.email || null,
      action,
      target_type: targetType,
      target_id: targetId,
      details,
    });
    if (error) throw error;
  }
}
