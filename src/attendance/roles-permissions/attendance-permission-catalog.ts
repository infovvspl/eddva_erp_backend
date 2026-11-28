/**
 * Default permission catalog for the Attendance module. Seeded into
 * `attendance_permissions_catalog` on boot (idempotent). Each entry is a
 * `resource` with its available `actions`; roles hold `{resource, actions[]}`
 * rules, and controllers gate routes with @RequirePermission({resource, action}).
 *
 * Typical roles (created by the Institute Admin, not seeded):
 *  - Attendance Officer: everything except settings/biometric management
 *  - Class Teacher:      student_attendance (read, mark), students (read), corrections (create)
 *  - Principal / HOD:    student_attendance + staff_attendance (read, approve), corrections (approve), reports
 */
export interface ResourceDefinition {
  resource: string;
  name: string;
  description: string;
  available_actions: readonly string[];
}

export const ATTENDANCE_RESOURCE_CATALOG: readonly ResourceDefinition[] = [
  {
    resource: 'dashboard',
    name: 'Attendance Dashboard',
    description: 'View attendance dashboard statistics',
    available_actions: ['read'],
  },
  {
    resource: 'settings',
    name: 'Attendance Settings',
    description: 'School-day timings, late/half-day rules and the approval workflow switch',
    available_actions: ['read', 'update'],
  },
  {
    resource: 'branches',
    name: 'Branches',
    description: 'Manage branches (campuses) used for branch-wise attendance',
    available_actions: ['read', 'create', 'update', 'delete'],
  },
  {
    resource: 'classes',
    name: 'Classes & Sections',
    description: 'Manage classes and their sections',
    available_actions: ['read', 'create', 'update', 'delete'],
  },
  {
    resource: 'subjects',
    name: 'Subjects',
    description: 'Manage subjects used for subject-wise attendance',
    available_actions: ['read', 'create', 'update', 'delete'],
  },
  {
    resource: 'students',
    name: 'Student Roster',
    description: 'Manage the student roster, biometric ids and QR codes',
    available_actions: ['read', 'create', 'update', 'delete'],
  },
  {
    resource: 'student_attendance',
    name: 'Student Attendance',
    description:
      'View and mark daily / class / section / subject-wise student attendance; approve pending marks',
    available_actions: ['read', 'mark', 'approve'],
  },
  {
    resource: 'qr_attendance',
    name: 'QR Attendance',
    description: 'Scan student QR codes to record check-in / check-out',
    available_actions: ['scan'],
  },
  {
    resource: 'employees',
    name: 'Employee Roster',
    description: 'Manage employees and teachers tracked for attendance',
    available_actions: ['read', 'create', 'update', 'delete'],
  },
  {
    resource: 'shifts',
    name: 'Shift Management',
    description: 'Manage shifts and assign them to employees',
    available_actions: ['read', 'create', 'update', 'delete', 'assign'],
  },
  {
    resource: 'calendar',
    name: 'Working Days & Holidays',
    description: 'Configure the weekly working-day pattern and the holiday list',
    available_actions: ['read', 'update'],
  },
  {
    resource: 'staff_attendance',
    name: 'Staff Attendance',
    description:
      'View and mark employee / teacher attendance, manual check-in/out; approve pending marks',
    available_actions: ['read', 'mark', 'approve'],
  },
  {
    resource: 'leaves',
    name: 'Leave Requests',
    description: 'Record and approve student / employee leave that marks days as approved leave',
    available_actions: ['read', 'create', 'approve'],
  },
  {
    resource: 'corrections',
    name: 'Attendance Corrections',
    description: 'Request corrections to attendance and approve or reject them',
    available_actions: ['read', 'create', 'approve'],
  },
  {
    resource: 'biometric',
    name: 'Biometric Devices',
    description: 'Register biometric devices, rotate their keys, and review the punch log',
    available_actions: ['read', 'manage'],
  },
  {
    resource: 'reports',
    name: 'Attendance Reports',
    description: 'Run attendance reports and export them to Excel / PDF',
    available_actions: ['read', 'export'],
  },
  {
    resource: 'notifications',
    name: 'Notification Log',
    description: 'View the attendance notification outbox',
    available_actions: ['read'],
  },
];
