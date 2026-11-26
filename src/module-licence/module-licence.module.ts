import { Logger, Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { LmsModuleCatalogue } from './lms-module-catalogue.service';
import { MODULE_LICENCE_CONFIG, ModuleLicenceConfig, loadModuleLicenceConfig } from './module-licence.config';
import { ModuleLicenceInterceptor } from './module-licence.interceptor';

/**
 * The licence settings and the one LMS module-list lookup. Kept apart from the interceptor so the navigation module can use the
 * lookup without registering the global interceptor early: global interceptors run in the order their modules are scanned, and
 * the licence check must come AFTER the tenant check.
 */
@Module({
  providers: [
    {
      provide: MODULE_LICENCE_CONFIG,
      useFactory: (): ModuleLicenceConfig => {
        const config = loadModuleLicenceConfig(); // a bad value stops the application here
        if (config.mode !== 'off') new Logger('ModuleLicence').log(`ERP_MODULE_LICENCE=${config.mode}`);
        return config;
      },
    },
    LmsModuleCatalogue,
  ],
  exports: [MODULE_LICENCE_CONFIG, LmsModuleCatalogue],
})
export class LmsCatalogueModule {}

/**
 * Module licences (WP3c): off by default (ERP_MODULE_LICENCE=off|log|enforce). See README.md.
 * Import this AFTER TenancyModule in the app module.
 */
@Module({
  imports: [LmsCatalogueModule],
  // One instance, reachable by class (summaries, tests) and registered globally.
  providers: [ModuleLicenceInterceptor, { provide: APP_INTERCEPTOR, useExisting: ModuleLicenceInterceptor }],
})
export class ModuleLicenceModule {}
