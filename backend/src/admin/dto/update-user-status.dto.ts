import { IsBoolean, IsNotEmpty } from 'class-validator';

export class UpdateUserStatusDto {
  @IsNotEmpty({ message: 'is_active status is required' })
  @IsBoolean({ message: 'is_active must be a boolean value' })
  is_active: boolean;
}
