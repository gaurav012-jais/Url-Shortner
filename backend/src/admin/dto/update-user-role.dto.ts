import { IsIn, IsNotEmpty } from 'class-validator';

export class UpdateUserRoleDto {
  @IsNotEmpty({ message: 'Role is required' })
  @IsIn(['admin', 'user'], { message: 'Role must be either admin or user' })
  role: 'admin' | 'user';
}
