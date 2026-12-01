import { SubscriptionPlan, UserRole } from '../entities/user.entity';

export interface PlanHolder {
  role?: string | null;
  plan?: string | null;
  plan_expires_at?: Date | string | null;
}

export function isPaidPlanActive(user?: PlanHolder | null): boolean {
  if (!user) return false;
  if (user.role === UserRole.ADMIN || user.role === 'admin') return true;
  if (user.plan !== SubscriptionPlan.PRO && user.plan !== SubscriptionPlan.ENTERPRISE) {
    return false;
  }
  if (user.plan_expires_at && new Date() > new Date(user.plan_expires_at)) {
    return false;
  }
  return true;
}

export function getEffectivePlan(user?: PlanHolder | null): 'free' | 'pro' | 'enterprise' {
  if (!user) return 'free';
  if (user.role === UserRole.ADMIN || user.role === 'admin') return 'enterprise';
  if (!isPaidPlanActive(user)) return 'free';
  return user.plan === SubscriptionPlan.ENTERPRISE ? 'enterprise' : 'pro';
}
