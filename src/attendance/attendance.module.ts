import { Module } from '@nestjs/common';
import { AttendanceAuthModule } from './auth/attendance-auth.module';
import { AttendanceRolesPermissionsModule } from './roles-permissions/attendance-roles-permissions.module';

import { AttendanceAuditService } from './common/attendance-audit.service';
import { AttendanceNotificationService } from './common/attendance-notification.service';
import { AttendanceEngineService } from './common/attendance-engine.service';
import { AttendanceScopeService } from './common/attendance-scope.service';

import { AttendanceSettingsService } from './setup/settings.service';
import { AttendanceCalendarService } from './setup/calendar.service';
import { AttendanceStructureService } from './setup/structure.service';
import { BranchesController, ClassesController, SubjectsController } from './setup/structure.controller';
import { CalendarController, SettingsController } from './setup/settings.controller';

import { AttendanceRosterService } from './roster/roster.service';
import { EmployeesController, StudentsController } from './roster/roster.controller';

import { StudentAttendanceService } from './student-attendance/student-attendance.service';
import { QrScanService } from './student-attendance/qr-scan.service';
import { QrAttendanceController, StudentAttendanceController } from './student-attendance/student-attendance.controller';

import { ShiftsService } from './staff-attendance/shifts.service';
import { StaffAttendanceService } from './staff-attendance/staff-attendance.service';
import { ShiftsController, StaffAttendanceController } from './staff-attendance/staff-attendance.controller';

import { LeavesService } from './workflow/leaves.service';
import { CorrectionsService } from './workflow/corrections.service';
import { CorrectionsController, LeavesController } from './workflow/workflow.controller';

import { BiometricService } from './biometric/biometric.service';
import { BiometricAdminController, BiometricDeviceGuard, BiometricIngestController } from './biometric/biometric.controller';

import { AttendanceReportsService } from './reports/reports.service';
import { AttendanceReportsController } from './reports/reports.controller';

import { AttendanceDashboardService } from './dashboard/dashboard.service';
import { AttendanceDashboardController } from './dashboard/dashboard.controller';

import { AttendanceScheduler } from './scheduler/attendance.scheduler';
import { GpsController, LmsGpsController, LmsGpsServiceKeyGuard } from './gps/gps-attendance.controller';
import { GpsAttendanceService } from './gps/gps-attendance.service';
import { ErpMailService } from '../common/mail/erp-mail.service';
import { AbsenceEmailService } from './absence-email/absence-email.service';
import { AbsenceEmailController } from './absence-email/absence-email.controller';

/**
 * Attendance Management — a self-contained island, built the same way as every
 * other business module here: own auth (SSO + direct login, own JWT secret),
 * own dynamic RBAC, own tables. No foreign keys to, or calls into, any other
 * business module; students and employees are tracked in this module's own
 * roster and can carry a `*_ref` pointing at their record elsewhere.
 *
 * Covers student attendance (daily / class / section / subject-wise, manual,
 * biometric, QR, late / early / half-day, leave, corrections + approval,
 * monthly %, history, branch-wise reports, Excel/PDF export) and staff
 * attendance (employees & teachers, biometric/manual check-in/out, late /
 * early / overtime / half-day, shifts, working days, monthly summary,
 * corrections + approval).
 */
@Module({
  imports: [AttendanceAuthModule, AttendanceRolesPermissionsModule],
  controllers: [
    BranchesController,
    ClassesController,
    SubjectsController,
    SettingsController,
    CalendarController,
    StudentsController,
    EmployeesController,
    StudentAttendanceController,
    QrAttendanceController,
    StaffAttendanceController,
    ShiftsController,
    LeavesController,
    CorrectionsController,
    BiometricIngestController,
    BiometricAdminController,
    AttendanceReportsController,
    AttendanceDashboardController,
    GpsController,
    LmsGpsController,
    AbsenceEmailController,
  ],
  providers: [
    AttendanceAuditService,
    AttendanceNotificationService,
    AttendanceEngineService,
    AttendanceScopeService,
    AttendanceSettingsService,
    AttendanceCalendarService,
    AttendanceStructureService,
    AttendanceRosterService,
    StudentAttendanceService,
    QrScanService,
    ShiftsService,
    StaffAttendanceService,
    LeavesService,
    CorrectionsService,
    BiometricService,
    BiometricDeviceGuard,
    AttendanceReportsService,
    AttendanceDashboardService,
    AttendanceScheduler,
    // ERP_GPS_ATTENDANCE: every GPS route answers 404 while the flag is off
    GpsAttendanceService,
    LmsGpsServiceKeyGuard,
    // ERP_ABSENCE_EMAIL: off by default
    ErpMailService,
    AbsenceEmailService,
  ],
})
export class AttendanceModule {}
