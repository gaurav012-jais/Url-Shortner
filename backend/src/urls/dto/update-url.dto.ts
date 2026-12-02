import {
  IsOptional,
  IsUrl,
  IsString,
  IsDateString,
  IsInt,
  Min,
  Max,
  MaxLength,
  IsArray,
  ArrayMaxSize,
  IsBoolean,
  ValidateIf,
} from 'class-validator';

export class UpdateUrlDto {
  @IsOptional()
  @MaxLength(2048, { message: 'Original URL cannot exceed 2048 characters' })
  @IsUrl(
    {
      protocols: ['http', 'https'],
      require_protocol: true,
      require_valid_protocol: true,
      allow_underscores: false,
    },
    { message: 'Original URL must be a valid HTTP or HTTPS URL' },
  )
  original_url?: string;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(255, { message: 'Title cannot exceed 255 characters' })
  title?: string | null;

  @IsOptional()
  @IsArray({ message: 'Tags must be an array of strings' })
  @ArrayMaxSize(20, { message: 'Maximum 20 tags allowed per URL' })
  @IsString({ each: true, message: 'Each tag must be a string' })
  @MaxLength(50, { each: true, message: 'Each tag cannot exceed 50 characters' })
  tags?: string[];

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsDateString({}, { message: 'Expiration date must be a valid ISO 8601 string' })
  expires_at?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsInt({ message: 'Max clicks must be an integer' })
  @Min(1, { message: 'Max clicks must be at least 1' })
  @Max(100000000, { message: 'Max clicks cannot exceed 100,000,000' })
  max_clicks?: number | null;

  @IsOptional()
  @IsString({ message: 'Password must be a string' })
  @MaxLength(100, { message: 'Password cannot exceed 100 characters' })
  password?: string;

  @IsOptional()
  @IsBoolean({ message: 'remove_password must be a boolean' })
  remove_password?: boolean;
}
