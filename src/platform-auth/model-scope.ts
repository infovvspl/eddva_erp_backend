/**
 * How each table that scopeFilter() can filter is laid out: which column holds the institute, which holds the branch, and
 * which hold the person who owns the row (for the `own` scope).
 *
 * These are the 27 Front Office and Admission tables, and the 2 student-fees tables, that carry both `institute_id` and `branch_id`. A spec reads the Prisma
 * schema and fails if this table and the schema disagree (a model gains or loses a column, or a new one appears), so a
 * filter can never name a column that is not there.
 *
 * Owner columns. `created_by` holds the ERP's own user id for a row a person made in the ERP, and a platform reference
 * (`lms_coaching:<uuid>`, `lms_school:<uuid>`, `erp:<id>`) for a row made through a platform token; the two never collide
 * because the legacy ids contain no colon (see docs/known-issues.md). `assigned_to` is NOT an owner column yet: in these tables
 * it is an employee id, not a user reference, and stays unusable until the platform user is written there (WP3d).
 * A table with no owner column cannot honour `own`: a grant whose widest scope is `own` shows nothing in it (fails closed).
 */
export interface ModelScope {
  instituteField: 'institute_id' | 'instituteId';
  branchField: 'branch_id' | 'branchId';
  /** Columns holding the platform user reference of the owner. Empty: the table cannot honour `own`. */
  ownerFields: readonly string[];
}

const withOwner: ModelScope = { instituteField: 'institute_id', branchField: 'branch_id', ownerFields: ['created_by'] };
const withoutOwner: ModelScope = { instituteField: 'institute_id', branchField: 'branch_id', ownerFields: [] };

export const MODEL_SCOPES = {
  // Front Office
  FrontOfficeDepartment: withoutOwner,
  FrontOfficeEmployee: withoutOwner,
  FrontOfficeAvailabilitySlot: withoutOwner,
  FrontOfficeVisitor: withOwner,
  FrontOfficeVisitorLog: withOwner,
  FrontOfficeEnquiry: withOwner,
  FrontOfficeEnquiryFollowup: withoutOwner,
  FrontOfficeAppointment: withOwner,
  FrontOfficeComplaint: withOwner,
  FrontOfficeParcel: withOwner,
  FrontOfficeCallLog: withOwner,
  FrontOfficeComplaintUpdate: withoutOwner,
  FrontOfficeAttachment: withoutOwner,
  FrontOfficeNotification: withoutOwner,
  FrontOfficeDynamicRole: withoutOwner,
  FrontOfficeUserDynamicRole: withoutOwner,
  FrontOfficeSsoSession: withoutOwner,
  // Admission
  AdmissionAcademicSession: withOwner,
  AdmissionProgram: withOwner,
  AdmissionApplicant: withOwner,
  AdmissionEnquiry: withOwner,
  AdmissionApplication: withOwner,
  AdmissionEntranceTest: withOwner,
  AdmissionMeritList: withOwner,
  AdmissionFeeStructure: withOwner,
  AdmissionNotification: withoutOwner,
  AdmissionDynamicRole: withoutOwner,
  AdmissionUserDynamicRole: withoutOwner,
  AdmissionSsoSession: withoutOwner,
  // Student fees (branch-wise, 24 Nov 2026). Classes and fee structures carry no branch: they are institute-wide settings.
  // The fees keys allow only the scopes `branch` and `all` (no `own`), so neither table needs an owner column here.
  FeeStudent: withoutOwner,
  FeePayment: withoutOwner,
  StaffMember: withOwner,
  // Accounts (26 Nov 2026). A voucher is the only branch-wise table: its set-up tables (chart of accounts, cost centers, years) are institute-wide.
  // Its columns are camelCase like the rest of the Accounts tables. Accounts keys allow only the scopes `branch` and `all`, so no owner column.
  // Transport (26 Nov 2026). Stops, assignments, GPS data, subscriptions and payments follow their parent (vehicle / route / passenger). Fee plans are institute-wide.
  TransportVehicle: withoutOwner,
  TransportRoute: withoutOwner,
  TransportDriver: withoutOwner,
  TransportPassenger: withoutOwner,
  // Hostel (26 Nov 2026). Rooms and beds follow their block; allotments, passes, attendance, visitors, discipline and fees follow their resident.
  HostelBlock: withOwner,
  HostelResident: withOwner,
  HostelComplaint: withOwner,
  Voucher: { instituteField: 'instituteId', branchField: 'branchId', ownerFields: [] },
} as const satisfies Record<string, ModelScope>;

/**
 * Tables that carry an institute and a `branch_id` but whose branch is the MODULE'S OWN list (the admission fee campuses, the
 * Attendance branches, the Sales CRM branches), a number of its own, not the platform branch (a text id). They are not
 * branch-wise on the platform yet and are NOT filtered by the platform scope: making them so is the work of the branch-wise
 * rollout (see BRANCH-WISE-ERP-DEVELOPER-PROMPT.md), module by module. Until then they keep their own module login only.
 */
export const OWN_BRANCH_LIST_MODELS: readonly string[] = [
  'AdmissionBranch',
  'StudentFeeStructure',
  'AttendanceBranch',
  'AttendanceClass',
  'AttendanceGpsSite',
  'AttendanceGpsCheckin',
  'AttendanceEmployee',
  'AttendanceBiometricDevice',
  'CrmBranch',
  'CrmActivity',
  'CrmCustomer',
  'CrmLead',
  'CrmSale',
  'CrmSalesperson',
];

export type ScopedModel = keyof typeof MODEL_SCOPES;

export const supportsOwn = (model: ScopedModel): boolean => MODEL_SCOPES[model].ownerFields.length > 0;
