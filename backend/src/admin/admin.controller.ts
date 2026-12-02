import {
  Controller,
  Get,
  Patch,
  Post,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  HttpCode,
  HttpStatus,
  ParseUUIDPipe,
} from '@nestjs/common';
import { AdminService } from './admin.service';
import { AdminGuard } from '../auth/guards/admin.guard';
import { CurrentUser } from '../auth/decorators/get-user.decorator';
import { UpdateSettingsDto } from './dto/update-settings.dto';
import { UpdateUserRoleDto } from './dto/update-user-role.dto';
import { UpdateUserPlanDto } from './dto/update-user-plan.dto';
import { UpdateUserStatusDto } from './dto/update-user-status.dto';

@Controller('api/admin')
export class AdminController {
  constructor(private readonly adminService: AdminService) {}

  // Public endpoint for frontend to check limits (e.g. is guest password allowed, free click limits)
  @Get('public-limits')
  async getPublicLimits() {
    return this.adminService.getPublicLimits();
  }

  // All endpoints below require Admin privileges (AdminGuard)
  @Get('overview')
  @UseGuards(AdminGuard)
  async getOverview() {
    return this.adminService.getOverviewStats();
  }

  @Get('system-health')
  @UseGuards(AdminGuard)
  async getSystemHealth() {
    return this.adminService.getSystemHealth();
  }

  @Get('settings')
  @UseGuards(AdminGuard)
  async getSettings() {
    return this.adminService.getSettings();
  }

  @Patch('settings')
  @UseGuards(AdminGuard)
  async updateSettings(@Body() dto: UpdateSettingsDto) {
    return this.adminService.updateSettings(dto);
  }

  @Get('urls')
  @UseGuards(AdminGuard)
  async getUrls(
    @Query('page') page = '1',
    @Query('limit') limit = '20',
    @Query('search') search?: string,
    @Query('filter') filter?: string,
  ) {
    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
    return this.adminService.getAllUrls(pageNum, limitNum, search, filter);
  }

  @Patch('urls/:id/toggle')
  @UseGuards(AdminGuard)
  async toggleUrl(@Param('id', new ParseUUIDPipe({ version: '4' })) id: string) {
    return this.adminService.toggleUrl(id);
  }

  @Post('urls/:id/unlock')
  @UseGuards(AdminGuard)
  @HttpCode(HttpStatus.OK)
  async unlockUrl(@Param('id', new ParseUUIDPipe({ version: '4' })) id: string) {
    return this.adminService.unlockUrl(id);
  }

  @Delete('urls/:id')
  @UseGuards(AdminGuard)
  async deleteUrl(@Param('id', new ParseUUIDPipe({ version: '4' })) id: string) {
    return this.adminService.deleteUrl(id);
  }

  @Get('users')
  @UseGuards(AdminGuard)
  async getUsers(
    @Query('page') page = '1',
    @Query('limit') limit = '20',
    @Query('search') search?: string,
  ) {
    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
    return this.adminService.getAllUsers(pageNum, limitNum, search);
  }

  @Patch('users/:id/role')
  @UseGuards(AdminGuard)
  async updateUserRole(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: UpdateUserRoleDto,
    @CurrentUser('id') adminId: string,
  ) {
    return this.adminService.updateUserRole(id, dto.role, adminId);
  }

  @Patch('users/:id/plan')
  @UseGuards(AdminGuard)
  async updateUserPlan(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: UpdateUserPlanDto,
  ) {
    return this.adminService.updateUserPlan(id, dto.plan);
  }

  @Patch('users/:id/status')
  @UseGuards(AdminGuard)
  async updateUserStatus(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: UpdateUserStatusDto,
    @CurrentUser('id') adminId: string,
  ) {
    return this.adminService.updateUserStatus(id, dto.is_active, adminId);
  }
}

