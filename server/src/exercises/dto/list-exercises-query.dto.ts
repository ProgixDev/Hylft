import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';

export class ListExercisesQueryDto {
  @IsOptional()
  @IsString()
  body_part?: string;

  @IsOptional()
  @IsString()
  equipment?: string;

  @IsOptional()
  @IsIn(['beginner', 'intermediate', 'advanced'])
  difficulty?: 'beginner' | 'intermediate' | 'advanced';

  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  @Type(() => Number)
  limit?: number;

  @IsOptional()
  @IsString()
  cursor?: string; // last seen exercises.name for stable pagination

  // Skip exercises returned by /exercises/featured so the app can show them
  // first without duplicates. Opt-in to keep older app builds unchanged.
  @IsOptional()
  @IsBoolean()
  @Transform(({ value }) => value === true || value === 'true')
  exclude_featured?: boolean;
}
