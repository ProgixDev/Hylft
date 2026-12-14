import { createParamDecorator, ExecutionContext } from '@nestjs/common';

export class AdminRecord {
  user_id: string;
  email: string | null;
  status: 'invited' | 'active' | 'disabled';
  role_id: string;
  role: { id: string; name: string; permissions: string[] };
}

// Set by AdminPermissionGuard
export const CurrentAdmin = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AdminRecord => {
    return ctx.switchToHttp().getRequest().admin;
  },
);
