import { IsEmail, IsUUID } from 'class-validator';

export class InviteAdminDto {
  @IsEmail()
  email: string;

  @IsUUID()
  role_id: string;
}
