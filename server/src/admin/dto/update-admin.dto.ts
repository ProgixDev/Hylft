import { IsIn, IsOptional, IsUUID } from 'class-validator';

export class UpdateAdminDto {
  @IsOptional()
  @IsUUID()
  role_id?: string;

  @IsOptional()
  @IsIn(['active', 'disabled'])
  status?: 'active' | 'disabled';
}
