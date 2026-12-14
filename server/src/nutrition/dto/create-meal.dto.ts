import {
  IsString,
  IsNumber,
  IsOptional,
  IsIn,
  Min,
  IsUUID,
  IsISO8601,
} from 'class-validator';

export class CreateMealDto {
  /** Row id generated on the phone (offline mode), makes retries idempotent. */
  @IsUUID('4')
  @IsOptional()
  id?: string;

  /** When the meal was logged on the phone (may be earlier than the sync). */
  @IsISO8601()
  @IsOptional()
  logged_at?: string;

  @IsString()
  date: string; // YYYY-MM-DD

  @IsString()
  @IsIn(['breakfast', 'lunch', 'snack', 'dinner'])
  meal_type: string;

  @IsString()
  @IsOptional()
  food_id?: string; // FatSecret food id (or fallback id)

  @IsString()
  food_name: string;

  @IsString()
  @IsOptional()
  image_url?: string;

  @IsNumber()
  @Min(0)
  servings: number;

  @IsNumber()
  @Min(0)
  calories: number;

  @IsNumber()
  @Min(0)
  protein: number;

  @IsNumber()
  @Min(0)
  carbs: number;

  @IsNumber()
  @Min(0)
  fat: number;
}
