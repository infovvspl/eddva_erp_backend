import { PrismaClient } from '@prisma/client';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { AttendanceScopeService } from '../../attendance/common/attendance-scope.service';
import { LeavesService } from '../../attendance/workflow/leaves.service';
import { documentsRoot, StaffDocumentsService } from '../../staff/directory/staff-documents';
import { describeDatabase } from '../../tenancy/cli-safety';
import { ParcelsService } from './parcels';

/**
 * Parcels, staff documents and the leave calendar against a REAL PostgreSQL. OFF unless ERP_TEST_DATABASE_URL is set; refuses
 * anything but a LOCAL database whose name ends in _test.
 */
const url = process.env.ERP_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
jest.setTimeout(60_000);

const I = 'inst-small3';
const OTHER = 'inst-small3-other';
const PDF = Buffer.from('%PDF-1.4 test');

suite('parcels, staff documents and leave calendar (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  const audit = { log: jest.fn(async () => undefined) };
  const made: Record<string, number> = {};
  const actor = (inst: string) => ({ institute_id: inst, eddva_user_id: 'me' }) as never;

  const clean = async () => {
    const where = { institute_id: { in: [I, OTHER] } };
    await prisma.frontOfficeParcel.deleteMany({ where });
    await prisma.staffDocument.deleteMany({ where });
    await prisma.staffMember.deleteMany({ where });
    await prisma.attendanceLeave.deleteMany({ where });
    await prisma.attendanceEmployee.deleteMany({ where });
    await prisma.attendanceBranch.deleteMany({ where });
  };

  beforeAll(async () => {
    describeDatabase(url!);
    const u = new URL(url!);
    if (!['127.0.0.1', 'localhost', '::1'].includes(u.hostname) || !u.pathname.endsWith('_test')) throw new Error('ERP_TEST_DATABASE_URL must be a LOCAL *_test database');
    prisma = new PrismaClient({ datasources: { db: { url } } });
    await clean();
    const staff = await prisma.staffMember.create({ data: { institute_id: I, staff_code: 'S1', staff_type: 'teaching', full_name: 'Asha', designation: 'Teacher', date_of_joining: new Date('2026-01-01') } });
    made.staff = staff.staff_id;
    const branch = await prisma.attendanceBranch.create({ data: { institute_id: I, name: 'Main', code: 'M' } });
    const employee = await prisma.attendanceEmployee.create({ data: { institute_id: I, branch_id: branch.branch_id, employee_code: 'E1', name: 'Asha' } });
    made.employee = employee.employee_id;
  });
  afterAll(async () => {
    if (prisma) {
      if (made.staff) fs.rmSync(path.join(documentsRoot(), String(made.staff)), { recursive: true, force: true });
      await clean();
      await prisma.$disconnect();
    }
  });

  it('parcels: one institute only, and only the allowed steps', async () => {
    const parcels = new ParcelsService(prisma as never, audit as never, { assertWritable: jest.fn() } as never);
    const p = await parcels.create(I, { direction: 'incoming', courier_name: 'DTDC', tracking_number: 'T-77', sender_name: 'Books Ltd', recipient_name: 'Ravi' }, actor(I));
    expect(p.status).toBe('received');
    await expect(parcels.list(I, { q: 't-77' }, actor(I))).resolves.toHaveLength(1);
    await expect(parcels.list(OTHER, {}, actor(OTHER))).resolves.toEqual([]);
    await expect(parcels.setStatus(OTHER, p.parcel_id, { status: 'handed_over', handed_to: 'x' }, actor(OTHER))).rejects.toThrow('not found');
    await expect(parcels.setStatus(I, p.parcel_id, { status: 'delivered' }, actor(I))).rejects.toThrow('cannot become');
    await expect(parcels.setStatus(I, p.parcel_id, { status: 'handed_over' }, actor(I))).rejects.toThrow('who collected');
    await expect(parcels.setStatus(I, p.parcel_id, { status: 'handed_over', handed_to: 'Ravi' }, actor(I))).resolves.toMatchObject({ status: 'handed_over', handed_to: 'Ravi' });
    await expect(parcels.setStatus(I, p.parcel_id, { status: 'returned' }, actor(I))).rejects.toThrow('cannot become');
  });

  it('documents: real files only, never another institute, the server path is not shown', async () => {
    const docs = new StaffDocumentsService(prisma as never, audit as never);
    const file = (o: Partial<{ mimetype: string; buffer: Buffer; originalname: string }> = {}) => ({ originalname: '../../etc/id.pdf', mimetype: 'application/pdf', size: PDF.length, buffer: PDF, ...o });
    const dto = { doc_type: 'id_proof', title: 'Aadhaar' };
    await expect(docs.upload(actor(I), made.staff, dto, file({ buffer: Buffer.from('<script>') }))).rejects.toThrow('Only PDF');
    await expect(docs.upload(actor(I), made.staff, dto, file({ mimetype: 'text/html' }))).rejects.toThrow('Only PDF');
    await expect(docs.upload(actor(OTHER), made.staff, dto, file())).rejects.toThrow('not found');
    const doc = await docs.upload(actor(I), made.staff, dto, file());
    expect(doc).toMatchObject({ file_name: 'id.pdf' });
    expect(doc).not.toHaveProperty('file_path');
    const { absolute } = await docs.download(actor(I), made.staff, doc.document_id);
    expect(absolute.startsWith(documentsRoot())).toBe(true);
    await expect(docs.download(actor(OTHER), made.staff, doc.document_id)).rejects.toThrow('not found');
    await docs.remove(actor(I), made.staff, doc.document_id);
    expect(fs.existsSync(absolute)).toBe(false);
  });

  it('leave calendar: each day of an approved or pending leave, inside the month and the institute', async () => {
    const scope = new AttendanceScopeService(prisma as never, {} as never);
    const leaves = new LeavesService(prisma as never, {} as never, {} as never, {} as never, scope);
    const leave = (from: string, to: string, status: 'approved' | 'pending' | 'rejected') =>
      prisma.attendanceLeave.create({ data: { institute_id: I, person_type: 'employee', employee_id: made.employee, from_date: new Date(from), to_date: new Date(to), reason: 'x', status, applied_by: 'me' } });
    await leave('2027-01-30', '2027-02-02', 'approved');
    await leave('2027-02-10', '2027-02-10', 'pending');
    await leave('2027-02-20', '2027-02-20', 'rejected');
    const feb = await leaves.calendar(actor(I), { month: '2027-02' });
    expect(feb.days.map((d) => d.date)).toEqual(['2027-02-01', '2027-02-02', '2027-02-10']);
    expect(feb.days[0].entries[0]).toMatchObject({ name: 'Asha', person_type: 'employee', status: 'approved' });
    await expect(leaves.calendar(actor(OTHER), { month: '2027-02' })).resolves.toMatchObject({ days: [] });
  });
});
