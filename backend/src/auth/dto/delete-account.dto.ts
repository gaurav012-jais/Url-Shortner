import { IsNotEmpty, IsString } from 'class-validator';

export class DeleteAccountDto {
  @IsNotEmpty({ message: 'Password confirmation is required to delete your account' })
  @IsString()
  password: string;
}
