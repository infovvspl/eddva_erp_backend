/** entityType strings used with the shared core AuditService (via AttendanceAuditService). */
export const ATTENDANCE_ENTITY = {
  BRANCH: 'attendance_branch',
  CLASS: 'attendance_class',
  SECTION: 'attendance_section',
  SUBJECT: 'attendance_subject',
  SETTINGS: 'attendance_settings',
  STUDENT: 'attendance_student',
  EMPLOYEE: 'attendance_employee',
  SHIFT: 'attendance_shift',
  SHIFT_ASSIGNMENT: 'attendance_shift_assignment',
  HOLIDAY: 'attendance_holiday',
  WORKING_DAYS: 'attendance_working_days',
  STUDENT_RECORD: 'attendance_student_record',
  STAFF_RECORD: 'attendance_staff_record',
  LEAVE: 'attendance_leave',
  CORRECTION: 'attendance_correction',
  DEVICE: 'attendance_biometric_device',
} as const;
