import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Url } from './entities/url.entity';
import { User } from '../users/entities/user.entity';
import { SystemSetting } from '../admin/entities/system-setting.entity';
import { UrlsService } from './urls.service';
import { UrlsController } from './urls.controller';
import { UrlSafetyService } from './utils/url-safety.service';

@Module({
  imports: [TypeOrmModule.forFeature([Url, SystemSetting, User])],
  controllers: [UrlsController],
  providers: [UrlsService, UrlSafetyService],
  exports: [UrlsService, UrlSafetyService],
})
export class UrlsModule {}

