import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from './prisma/prisma.module';
import { AuditModule } from './audit/audit.module';
import { NumberingModule } from './numbering/numbering.module';
import { AuthModule } from './auth/auth.module';
import { PdfModule } from './pdf/pdf.module';
import { CanteenModule } from './canteen/canteen.module';
import { LibraryModule } from './library/library.module';
import { SportsModule } from './sports/sports.module';
import { FrontOfficeModule } from './front-office/front-office.module';
import { InventoryModule } from './inventory/inventory.module';
import { TransportModule } from './transport/transport.module';
import { AccountsModule } from './accounts/accounts.module';
import { SalesPurchaseModule } from './sales-purchase/sales-purchase.module';
import { AdmissionModule } from './admission/admission.module';
import { HostelModule } from './hostel/hostel.module';
import { AlumniModule } from './alumni/alumni.module';
import { StaffModule } from './staff/staff.module';
import { CrmModule } from './sales-crm/crm.module';
import { AttendanceModule } from './attendance/attendance.module';
import { StudentFeesModule } from './student-fees/student-fees.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { BranchFiguresModule } from './branch-figures/branch-figures';
import { ErpModulesModule } from './erp-modules/erp-modules.module';
import { CoreUsersModule } from './core-users/core-users.module';
import { TenancyModule } from './tenancy/tenancy.module';
import { PlatformAuthModule } from './platform-auth/platform-auth.module';
import { ModuleLicenceModule } from './module-licence/module-licence.module';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { backgroundJobModules } from './common/background-jobs';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    // off where the database is shared with another running ERP (staging): see common/background-jobs.ts
    ...backgroundJobModules(),
    PrismaModule,
    AuditModule,
    NumberingModule,
    AuthModule,
    PdfModule,
    CanteenModule,
    LibraryModule,
    SportsModule,
    FrontOfficeModule,
    InventoryModule,
    TransportModule,
    AccountsModule,
    SalesPurchaseModule,
    AdmissionModule,
    HostelModule,
    AlumniModule,
    StaffModule,
    AttendanceModule,
    CrmModule,
    StudentFeesModule,
    DashboardModule,
    BranchFiguresModule, // ERP_LMS_FIGURES, off by default
    ErpModulesModule,
    CoreUsersModule,
    TenancyModule,
    PlatformAuthModule,
    ModuleLicenceModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
