import { IsIn, IsNotEmpty } from 'class-validator';

export class UpdateUserPlanDto {
  @IsNotEmpty({ message: 'Plan is required' })
  @IsIn(['free', 'pro', 'enterprise'], {
    message: 'Plan must be one of: free, pro, enterprise',
  })
  plan: 'free' | 'pro' | 'enterprise';
}
