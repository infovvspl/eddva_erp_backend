import { Module } from '@nestjs/common';
import { LmsCatalogueModule } from '../module-licence/module-licence.module';
import { ErpModulesController } from './erp-modules.controller';
import { ErpModulesService } from './erp-modules.service';

@Module({
  imports: [LmsCatalogueModule],
  controllers: [ErpModulesController],
  providers: [ErpModulesService],
})
export class ErpModulesModule {}
