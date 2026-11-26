import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { BranchWriteGate } from '../../platform-auth/branch-write-gate';
import { HoWho, bedScope, blockScope, complaintScope, instituteOf, residentScope, roomScope, viaResident } from './ho-actor';

/**
 * Institute-scoped existence checks shared by every Hostel service. Each
 * accepts an optional transaction client so the check participates in the
 * caller's transaction. A row belonging to another institute is reported as
 * "not found", never leaked.
 *
 * The `lock*` helpers take a `SELECT … FOR UPDATE` row lock held until the
 * surrounding transaction ends, serialising the operations that must not race
 * (allotments into one room, payments against one invoice, scans of one pass).
 * They MUST be called inside `$transaction`.
 *
 * Branch-wise: every lookup takes either an institute id (exactly as before: no branch filter) or the calling actor, in which case the
 * record must also be inside the actor's branches (another branch's is reported as "not found"). `assertWritable` refuses a change to
 * a record whose branch is closed.
 */
@Injectable()
export class HostelLookupService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly gate?: BranchWriteGate,
  ) {}

  private db(tx?: Prisma.TransactionClient): Prisma.TransactionClient {
    return tx ?? this.prisma;
  }

  async block(who: HoWho, id: number, tx?: Prisma.TransactionClient) {
    const row = await this.db(tx).hostelBlock.findFirst({
      where: { AND: [{ block_id: id, institute_id: instituteOf(who), deleted_at: null }, blockScope(who)] },
    });
    if (!row) throw new NotFoundException(`Hostel block #${id} not found`);
    return row;
  }

  async room(who: HoWho, id: number, tx?: Prisma.TransactionClient) {
    const row = await this.db(tx).hostelRoom.findFirst({
      where: { AND: [{ room_id: id, institute_id: instituteOf(who), deleted_at: null }, roomScope(who)] },
      include: { block: true },
    });
    if (!row) throw new NotFoundException(`Room #${id} not found`);
    return row;
  }

  async bed(who: HoWho, id: number, tx?: Prisma.TransactionClient) {
    const row = await this.db(tx).hostelBed.findFirst({
      where: { AND: [{ bed_id: id, institute_id: instituteOf(who), deleted_at: null }, bedScope(who)] },
    });
    if (!row) throw new NotFoundException(`Bed #${id} not found`);
    return row;
  }

  async resident(
    who: HoWho,
    id: number,
    tx?: Prisma.TransactionClient,
  ) {
    const row = await this.db(tx).hostelResident.findFirst({
      where: { AND: [{ resident_id: id, institute_id: instituteOf(who) }, residentScope(who)] },
    });
    if (!row) throw new NotFoundException(`Hostel resident #${id} not found`);
    return row;
  }

  async allotment(
    who: HoWho,
    id: number,
    tx?: Prisma.TransactionClient,
  ) {
    const row = await this.db(tx).hostelRoomAllotment.findFirst({
      where: { AND: [{ allotment_id: id, institute_id: instituteOf(who) }, viaResident(who)] },
    });
    if (!row) throw new NotFoundException(`Allotment #${id} not found`);
    return row;
  }

  async gatePass(
    who: HoWho,
    id: number,
    tx?: Prisma.TransactionClient,
  ) {
    const row = await this.db(tx).hostelGatePass.findFirst({
      where: { AND: [{ gate_pass_id: id, institute_id: instituteOf(who) }, viaResident(who)] },
    });
    if (!row) throw new NotFoundException(`Gate pass #${id} not found`);
    return row;
  }

  async complaint(
    who: HoWho,
    id: number,
    tx?: Prisma.TransactionClient,
  ) {
    const row = await this.db(tx).hostelComplaint.findFirst({
      where: { AND: [{ complaint_id: id, institute_id: instituteOf(who) }, complaintScope(who)] },
    });
    if (!row) throw new NotFoundException(`Complaint #${id} not found`);
    return row;
  }

  async feePlan(
    instituteId: string,
    id: number,
    tx?: Prisma.TransactionClient,
  ) {
    const row = await this.db(tx).hostelFeePlan.findFirst({
      where: { fee_plan_id: id, institute_id: instituteId, deleted_at: null },
    });
    if (!row) throw new NotFoundException(`Fee plan #${id} not found`);
    return row;
  }

  async invoice(
    who: HoWho,
    id: number,
    tx?: Prisma.TransactionClient,
  ) {
    const row = await this.db(tx).hostelFeeInvoice.findFirst({
      where: { AND: [{ invoice_id: id, institute_id: instituteOf(who) }, viaResident(who)] },
    });
    if (!row) throw new NotFoundException(`Invoice #${id} not found`);
    return row;
  }

  /** Active staff assignment in this institute — the only valid target for warden / assignee ids. */
  async staffMember(
    instituteId: string,
    eddvaUserId: string,
    tx?: Prisma.TransactionClient,
  ) {
    const row = await this.db(tx).hostelUserDynamicRole.findFirst({
      where: {
        institute_id: instituteId,
        eddva_user_id: eddvaUserId,
        is_active: true,
      },
      select: { eddva_user_id: true, user_name: true },
    });
    if (!row) {
      throw new NotFoundException(
        `No active hostel staff member with id "${eddvaUserId}" in this institute`,
      );
    }
    return row;
  }

  // ─── Row locks ────────────────────────────────────────────────────────────

  async lockRooms(
    instituteId: string,
    ids: number[],
    tx: Prisma.TransactionClient,
  ): Promise<void> {
    const unique = [...new Set(ids)].sort((a, b) => a - b); // fixed order → no deadlocks
    if (unique.length === 0) return;
    const locked = await tx.$queryRaw<Array<{ room_id: number }>>(Prisma.sql`
      SELECT room_id FROM hostel_rooms
      WHERE room_id IN (${Prisma.join(unique)}) AND institute_id = ${instituteId} AND deleted_at IS NULL
      ORDER BY room_id
      FOR UPDATE
    `);
    if (locked.length !== unique.length) {
      throw new NotFoundException('Room not found');
    }
  }

  async lockResident(
    who: HoWho,
    id: number,
    tx: Prisma.TransactionClient,
  ) {
    const instituteId = instituteOf(who);
    const locked = await tx.$queryRaw<
      Array<{ resident_id: number }>
    >(Prisma.sql`
      SELECT resident_id FROM hostel_residents
      WHERE resident_id = ${id} AND institute_id = ${instituteId}
      FOR UPDATE
    `);
    if (locked.length === 0) {
      throw new NotFoundException(`Hostel resident #${id} not found`);
    }
    return this.resident(who, id, tx);
  }

  async lockInvoice(
    who: HoWho,
    id: number,
    tx: Prisma.TransactionClient,
  ) {
    const instituteId = instituteOf(who);
    const locked = await tx.$queryRaw<Array<{ invoice_id: number }>>(Prisma.sql`
      SELECT invoice_id FROM hostel_fee_invoices
      WHERE invoice_id = ${id} AND institute_id = ${instituteId}
      FOR UPDATE
    `);
    if (locked.length === 0) {
      throw new NotFoundException(`Invoice #${id} not found`);
    }
    return this.invoice(who, id, tx);
  }

  async lockGatePass(
    who: HoWho,
    id: number,
    tx: Prisma.TransactionClient,
  ) {
    const instituteId = instituteOf(who);
    const locked = await tx.$queryRaw<
      Array<{ gate_pass_id: number }>
    >(Prisma.sql`
      SELECT gate_pass_id FROM hostel_gate_passes
      WHERE gate_pass_id = ${id} AND institute_id = ${instituteId}
      FOR UPDATE
    `);
    if (locked.length === 0) {
      throw new NotFoundException(`Gate pass #${id} not found`);
    }
    return this.gatePass(who, id, tx);
  }

  // ─── Closed branches ──────────────────────────────────────────────────────

  /**
   * The branch a hostel record belongs to: its own `branch_id` when its table has one (block, resident, complaint), else the branch of
   * its resident, its room's block or its block. null = the whole institute.
   */
  async branchOf(row: Record<string, unknown>, tx?: Prisma.TransactionClient): Promise<string | null> {
    if ('branch_id' in row) return (row.branch_id as string | null) ?? null;
    const db = this.db(tx);
    if (typeof row.resident_id === 'number') {
      return (await db.hostelResident.findUnique({ where: { resident_id: row.resident_id }, select: { branch_id: true } }))?.branch_id ?? null;
    }
    if (typeof row.room_id === 'number') {
      return (await db.hostelRoom.findUnique({ where: { room_id: row.room_id }, select: { block: { select: { branch_id: true } } } }))?.block.branch_id ?? null;
    }
    if (typeof row.block_id === 'number') {
      return (await db.hostelBlock.findUnique({ where: { block_id: row.block_id }, select: { branch_id: true } }))?.branch_id ?? null;
    }
    return null;
  }

  /** A closed branch is read-only: refuse (422) a change to a record that belongs to one. Records with no branch pass. */
  async assertWritable(row: Record<string, unknown>, tx?: Prisma.TransactionClient): Promise<void> {
    const branch = await this.branchOf(row, tx);
    if (branch) await this.gate?.assertWritable(branch);
  }
}
