import { PrismaClient } from '@prisma/client';
import { Grant } from '../platform-auth/authorize';
import { BranchWriteGate } from '../platform-auth/branch-write-gate';
import { PlatformAccess } from '../platform-auth/platform-access';
import { describeDatabase } from '../tenancy/cli-safety';
import { AllotmentsService } from './allotments/allotments.service';
import { TransferRequestsService } from './allotments/transfer-requests.service';
import { BlocksService } from './blocks/blocks.service';
import { HoActor, platformHoActor } from './common/ho-actor';
import { HostelLookupService } from './common/hostel-lookup.service';
import { HostelOccupancyService } from './common/hostel-occupancy.service';
import { HostelOccupancyStatsService } from './common/hostel-occupancy-stats.service';
import { ResidentsService } from './residents/residents.service';
import { BedsService } from './rooms/beds.service';
import { RoomsService } from './rooms/rooms.service';

/**
 * Branch-wise Hostel against a REAL PostgreSQL. A block and a resident belong to one branch; rooms and beds follow their block;
 * allotments and transfer requests follow their resident. A branch user sees and changes only their branch; a resident can only live
 * in a room of their own branch; a closed branch is read-only; the module login is unchanged. OFF unless ERP_TEST_DATABASE_URL is set;
 * refuses anything but a LOCAL database whose name ends in _test.
 */
const url = process.env.ERP_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
jest.setTimeout(60_000);

const INSTITUTE = 'inst-ho-1';
const PA = 'a1c3e5f7-1b3d-4f50-8a62-c4e6f8091a2b';
const PB = 'b2d4f6a8-2c4e-4061-9b73-d5f7a9102b3c';
const ME = 'lms_coaching:9c4f5a3b-6ead-4f8b-8b54-8d70aebfc243';

suite('hostel layout and residents, branch-wise (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  let blocks: BlocksService;
  let rooms: RoomsService;
  let beds: BedsService;
  let residents: ResidentsService;
  let allotments: AllotmentsService;
  let transfers: TransferRequestsService;
  let branchA = '';
  let branchB = '';
  const audit = { log: jest.fn(async () => undefined) };
  const notifications = { notifyStaff: jest.fn(async () => undefined), notifyGuardian: jest.fn(async () => undefined), notify: jest.fn(async () => undefined), queue: jest.fn(async () => undefined), createMany: jest.fn(async () => undefined) };

  beforeAll(async () => {
    const target = describeDatabase(url!);
    if (!target.local || !target.database.endsWith('_test')) throw new Error(`ERP_TEST_DATABASE_URL must be a LOCAL *_test database (got ${target.host}/${target.database})`);
    prisma = new PrismaClient({ datasourceUrl: url });
    const gate = new BranchWriteGate(prisma as never);
    const lookup = new HostelLookupService(prisma as never, gate);
    const stats = new HostelOccupancyStatsService(prisma as never);
    const occupancy = new HostelOccupancyService(lookup);
    blocks = new BlocksService(prisma as never, lookup, stats, audit as never);
    rooms = new RoomsService(prisma as never, lookup, occupancy, audit as never);
    beds = new BedsService(prisma as never, lookup, audit as never);
    residents = new ResidentsService(prisma as never, lookup, audit as never, notifications as never);
    allotments = new AllotmentsService(prisma as never, lookup, occupancy, audit as never, notifications as never);
    transfers = new TransferRequestsService(prisma as never, lookup, allotments, audit as never, notifications as never);
  });
  afterAll(async () => {
    await clean();
    await prisma.$disconnect();
  });

  async function clean() {
    for (const t of ['hostel_transfer_requests', 'hostel_room_allotments', 'hostel_beds', 'hostel_rooms', 'hostel_residents', 'hostel_blocks']) {
      await prisma.$executeRawUnsafe(`DELETE FROM ${t} WHERE institute_id = '${INSTITUTE}'`).catch(() => undefined);
    }
    await prisma.$executeRawUnsafe(`DELETE FROM erp_branches WHERE tenant_id IN (SELECT id FROM erp_tenants WHERE institute_id = '${INSTITUTE}')`);
    await prisma.$executeRawUnsafe(`DELETE FROM erp_tenants WHERE institute_id = '${INSTITUTE}'`);
  }

  beforeEach(async () => {
    await clean();
    const tenant = await prisma.erpTenant.create({ data: { institute_id: INSTITUTE, name: 'Ho Test', source: 'PLATFORM', edition: 'SCHOOL' } as never });
    branchA = (await prisma.erpBranch.create({ data: { tenant_id: tenant.id, platform_branch_id: PA, name: 'Branch A', code: 'A' } })).id;
    branchB = (await prisma.erpBranch.create({ data: { tenant_id: tenant.id, platform_branch_id: PB, name: 'Branch B', code: 'B' } })).id;
    audit.log.mockClear();
  });

  const platformActor = (grants: Grant[], key: string): HoActor => {
    const branches = new Map([[PA, { id: branchA, code: 'A', status: 'ACTIVE' as const }], [PB, { id: branchB, code: 'B', status: 'ACTIVE' as const }]]);
    const token: PlatformAccess = {
      userRef: ME, instituteId: INSTITUTE, tenantId: 't', platformTenantId: 'pt', edition: 'SCHOOL', mods: ['erp.hostel'],
      grants, key, effectiveScope: 'all', branch: null, branches,
    };
    return platformHoActor({ platformAccess: token });
  };
  const K = 'erp.hostel.block.view';
  const KEYS = ['erp.hostel.block.view', 'erp.hostel.block.manage', 'erp.hostel.room.view', 'erp.hostel.room.manage', 'erp.hostel.resident.view', 'erp.hostel.resident.manage', 'erp.hostel.allotment.view', 'erp.hostel.allotment.manage', 'erp.hostel.allotment.approve'];
  const grant = (b: string[], keys: string[], scope: 'branch' | 'all'): Grant => ({ b, p: keys.map((k) => `${k}:${scope}`) } as unknown as Grant);
  const OWNER = () => platformActor([grant(['*'], KEYS, 'all')], K);
  const HEAD_A = () => platformActor([grant([PA], KEYS, 'branch')], K);
  const HEAD_B = () => platformActor([grant([PB], KEYS, 'branch')], K);
  const LEGACY = { eddva_user_id: 'legacy-admin', institute_id: INSTITUTE, user_name: 'Admin', user_role: 'admin', is_institute_admin: true } as HoActor;

  const block = (a: HoActor, name: string) => blocks.create(a, { name, gender_type: 'mixed', total_floors: 3 } as never);
  const room = (a: HoActor, blockId: number, no: string, capacity = 2) => rooms.create(a, { block_id: blockId, room_number: no, floor: 1, room_type: capacity === 1 ? 'single' : 'double', capacity } as never);
  const person = (a: HoActor, ref: string) => residents.create(a, { student_ref: ref, student_name: `Student ${ref}`, gender: 'male', guardian_name: 'Guardian', guardian_phone: '9000000001' } as never);
  const place = (a: HoActor, residentId: number, roomId: number, bedId?: number) => allotments.create(a, residentId, { room_id: roomId, bed_id: bedId, academic_year: '2026-27' } as never);

  it("blocks, rooms, beds and residents: filed in the caller's branch, listed and opened per branch; another branch's is 404 to open, change and delete", async () => {
    const ba = await block(HEAD_A(), 'Block A');
    const bb = await block(HEAD_B(), 'Block B');
    expect([ba.branch_id, bb.branch_id]).toEqual([branchA, branchB]);
    const ra = await room(HEAD_A(), ba.block_id, '101');
    const rb = await room(HEAD_B(), bb.block_id, '201');
    const bedA = await beds.create(HEAD_A(), ra.room_id, { bed_number: 'B1' } as never);
    const bedB = await beds.create(HEAD_B(), rb.room_id, { bed_number: 'B1' } as never);
    const pa = await person(HEAD_A(), 'S-A');
    const pb = await person(HEAD_B(), 'S-B');
    expect([pa.branch_id, pb.branch_id]).toEqual([branchA, branchB]);
    expect((await blocks.findAll(HEAD_A(), {} as never)).data.map((b) => b.block_id)).toEqual([ba.block_id]);
    expect((await blocks.findAll(OWNER(), {} as never)).data).toHaveLength(2);
    expect((await rooms.findAll(HEAD_B(), {} as never)).data.map((r) => r.room_id)).toEqual([rb.room_id]);
    expect((await beds.findAll(HEAD_A(), {} as never)).data.map((b) => b.bed_id)).toEqual([bedA.bed_id]);
    expect((await residents.findAll(HEAD_A(), {} as never)).data.map((r) => r.resident_id)).toEqual([pa.resident_id]);
    expect((await residents.findAll(OWNER(), {} as never)).data).toHaveLength(2);
    await expect(blocks.findOne(HEAD_A(), bb.block_id)).rejects.toMatchObject({ status: 404 });
    await expect(blocks.update(HEAD_A(), bb.block_id, { description: 'x' } as never)).rejects.toMatchObject({ status: 404 });
    await expect(blocks.remove(HEAD_A(), bb.block_id)).rejects.toMatchObject({ status: 404 });
    await expect(rooms.findOne(HEAD_A(), rb.room_id)).rejects.toMatchObject({ status: 404 });
    await expect(rooms.update(HEAD_A(), rb.room_id, { description: 'x' } as never)).rejects.toMatchObject({ status: 404 });
    await expect(rooms.remove(HEAD_A(), rb.room_id)).rejects.toMatchObject({ status: 404 });
    await expect(beds.findOne(HEAD_A(), bedB.bed_id)).rejects.toMatchObject({ status: 404 });
    await expect(beds.update(HEAD_A(), bedB.bed_id, { bed_number: 'Z' } as never)).rejects.toMatchObject({ status: 404 });
    await expect(beds.remove(HEAD_A(), bedB.bed_id)).rejects.toMatchObject({ status: 404 });
    await expect(residents.findOne(HEAD_A(), pb.resident_id)).rejects.toMatchObject({ status: 404 });
    await expect(residents.update(HEAD_A(), pb.resident_id, { guardian_name: 'x' } as never)).rejects.toMatchObject({ status: 404 });
    await expect(residents.suspend(HEAD_A(), pb.resident_id, 'x')).rejects.toMatchObject({ status: 404 });
    await expect(rooms.create(HEAD_A(), { block_id: bb.block_id, room_number: '9', floor: 1, room_type: 'single', capacity: 1 } as never)).rejects.toMatchObject({ status: 404 });
    await expect(beds.create(HEAD_A(), rb.room_id, { bed_number: 'B2' } as never)).rejects.toMatchObject({ status: 404 });
  });

  it('allotments and transfers: a resident is placed only in a room of their own branch; the other branch\'s room or resident is 404; the Owner cannot cross branches (422)', async () => {
    const ba = await block(HEAD_A(), 'Block A');
    const bb = await block(HEAD_B(), 'Block B');
    const ra = await room(HEAD_A(), ba.block_id, '101');
    const ra2 = await room(HEAD_A(), ba.block_id, '102');
    const rb = await room(HEAD_B(), bb.block_id, '201');
    const pa = await person(HEAD_A(), 'S-A');
    const pb = await person(HEAD_B(), 'S-B');
    await expect(place(HEAD_A(), pa.resident_id, rb.room_id)).rejects.toMatchObject({ status: 404 });
    await expect(place(HEAD_A(), pb.resident_id, ra.room_id)).rejects.toMatchObject({ status: 404 });
    await expect(place(OWNER(), pa.resident_id, rb.room_id)).rejects.toMatchObject({ response: expect.objectContaining({ error: 'BRANCH_MISMATCH' }) });
    const al = await place(HEAD_A(), pa.resident_id, ra.room_id);
    const alB = await place(HEAD_B(), pb.resident_id, rb.room_id);
    expect(al.room.room_id).toBe(ra.room_id);
    expect((await allotments.findAll(HEAD_A(), {} as never)).data.map((x) => x.allotment_id)).toEqual([al.allotment_id]);
    expect((await allotments.findAll(OWNER(), {} as never)).data).toHaveLength(2);
    await expect(allotments.findOne(HEAD_A(), alB.allotment_id)).rejects.toMatchObject({ status: 404 });
    await expect(allotments.current(HEAD_A(), pb.resident_id)).rejects.toMatchObject({ status: 404 });
    await expect(allotments.history(HEAD_A(), pb.resident_id, {} as never)).rejects.toMatchObject({ status: 404 });
    await expect(allotments.roomHistory(HEAD_A(), rb.room_id, {} as never)).rejects.toMatchObject({ status: 404 });
    await expect(allotments.vacate(HEAD_A(), pb.resident_id, {} as never)).rejects.toMatchObject({ status: 404 });
    await expect(allotments.transfer(HEAD_A(), pb.resident_id, { room_id: ra2.room_id } as never)).rejects.toMatchObject({ status: 404 });
    await expect(allotments.transfer(HEAD_A(), pa.resident_id, { room_id: rb.room_id } as never)).rejects.toMatchObject({ status: 404 });
    const moved = await allotments.transfer(HEAD_A(), pa.resident_id, { room_id: ra2.room_id } as never);
    expect(moved.room.room_id).toBe(ra2.room_id);
    const req = await transfers.create(HEAD_A(), pa.resident_id, { requested_room_id: ra.room_id, reason: 'closer to class' } as never);
    expect((await transfers.findAll(HEAD_B(), {} as never)).data).toHaveLength(0);
    expect((await transfers.findAll(OWNER(), {} as never)).data).toHaveLength(1);
    await expect(transfers.findOne(HEAD_B(), req.transfer_id)).rejects.toMatchObject({ status: 404 });
    await expect(transfers.approve(HEAD_B(), req.transfer_id, {} as never)).rejects.toMatchObject({ status: 404 });
    await expect(transfers.cancel(HEAD_B(), req.transfer_id)).rejects.toMatchObject({ status: 404 });
    expect((await transfers.approve(HEAD_A(), req.transfer_id, {} as never)).status).toBe('approved');
    expect((await allotments.vacate(HEAD_A(), pa.resident_id, {} as never)) !== undefined).toBe(true);
  });

  it('naming a warden is refused on a platform sign-in for now (422); a whole-institute block has no branch', async () => {
    await expect(blocks.create(HEAD_A(), { name: 'W', gender_type: 'mixed', total_floors: 1, warden_user_id: 'someone' } as never)).rejects.toMatchObject({ response: expect.objectContaining({ error: 'ASSIGN_NOT_AVAILABLE' }) });
    const whole = await block(OWNER(), 'Whole');
    expect(whole.branch_id).toBeNull();
    expect((await blocks.findAll(HEAD_A(), {} as never)).data).toHaveLength(0);
    expect((await blocks.findAll(OWNER(), {} as never)).data).toHaveLength(1);
  });

  it('a closed branch is read-only (422) and can still be read; the module login is unchanged', async () => {
    const ba = await block(HEAD_A(), 'Block A');
    const ra = await room(HEAD_A(), ba.block_id, '101');
    const pa = await person(HEAD_A(), 'S-A');
    await prisma.erpBranch.update({ where: { id: branchA }, data: { status: 'CLOSED' } });
    await expect(block(HEAD_A(), 'Block A2')).rejects.toMatchObject({ status: 422 });
    await expect(blocks.update(HEAD_A(), ba.block_id, { description: 'x' } as never)).rejects.toMatchObject({ status: 422 });
    await expect(room(HEAD_A(), ba.block_id, '102')).rejects.toMatchObject({ status: 422 });
    await expect(beds.create(HEAD_A(), ra.room_id, { bed_number: 'B1' } as never)).rejects.toMatchObject({ status: 422 });
    await expect(person(HEAD_A(), 'S-A2')).rejects.toMatchObject({ status: 422 });
    await expect(place(HEAD_A(), pa.resident_id, ra.room_id)).rejects.toMatchObject({ status: 422 });
    expect((await rooms.findOne(HEAD_A(), ra.room_id))!.room_id).toBe(ra.room_id);
    // the module login: sees everything, what it creates has no branch
    expect((await blocks.findAll(LEGACY, {} as never)).data).toHaveLength(1);
    const legacyBlock = await block(LEGACY, 'Legacy block');
    expect(legacyBlock.branch_id).toBeNull();
    const legacyRoom = await room(LEGACY, legacyBlock.block_id, '1');
    const legacyPerson = await person(LEGACY, 'S-L');
    expect((await place(LEGACY, legacyPerson.resident_id, legacyRoom.room_id)).room.room_id).toBe(legacyRoom.room_id);
  });
});
