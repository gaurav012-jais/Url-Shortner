import { Controller, Get, Param, Query, Headers, UseGuards, ParseUUIDPipe } from '@nestjs/common';
import { AnalyticsService } from './analytics.service';
import { OptionalJwtAuthGuard } from '../auth/guards/optional-jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/get-user.decorator';
import { User } from '../users/entities/user.entity';

@Controller('api/analytics')
@UseGuards(OptionalJwtAuthGuard)
export class AnalyticsController {
  constructor(private readonly analyticsService: AnalyticsService) {}

  @Get('overview')
  async getOverview(
    @CurrentUser() user: User | null,
    @Query('range') range?: string,
    @Headers('x-guest-id') guestId?: string,
  ) {
    return this.analyticsService.getOverview(user?.id, user?.role, range, guestId);
  }

  @Get(':urlId')
  async getUrlAnalytics(
    @Param('urlId', new ParseUUIDPipe({ version: '4' })) urlId: string,
    @CurrentUser() user: User | null,
    @Headers('x-guest-id') guestId?: string,
  ) {
    return this.analyticsService.getUrlAnalytics(urlId, user?.id, user?.role, guestId);
  }
}

