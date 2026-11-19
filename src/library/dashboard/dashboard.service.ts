import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { requireInstituteId } from '../../common/utils/require-institute.util';

/**
 * The library summary in the shape the ERP web's all-modules dashboard reads (catalog, members, issues,
 * reservations, fines). Every figure is limited to ONE institute: the library tables carry institute_id, and a
 * missing institute is refused (requireInstituteId) instead of becoming a count across every institute.
 * `overdue` status is precomputed by lib-scheduler.service.ts, so counting it directly is cheap.
 * The library's own page uses LibDashboardService (GET api/library/dashboard/summary).
 */
@Injectable()
export class DashboardService {
  constructor(private readonly prisma: PrismaService) {}

  private dateRange(from?: string, to?: string) {
    if (!from && !to) return undefined;
    return {
      ...(from && { gte: new Date(from) }),
      ...(to && { lte: new Date(to) }),
    };
  }

  async getSummary(instituteId: string, from?: string, to?: string) {
    const institute_id = requireInstituteId(instituteId);
    const createdRange = this.dateRange(from, to);

    const [
      totalBooks,
      totalCopies,
      availableCopies,
      totalMembers,
      activeMembers,
      issuedByStatus,
      issuedInRange,
      returnedInRange,
      pendingFines,
      finesByStatus,
      reservationsByStatus,
    ] = await Promise.all([
      this.prisma.libBook.count({ where: { institute_id } }),
      this.prisma.libBookCopy.count({ where: { institute_id } }),
      this.prisma.libBookCopy.count({
        where: { institute_id, status: 'available' },
      }),
      this.prisma.libMember.count({ where: { institute_id } }),
      this.prisma.libMember.count({
        where: { institute_id, status: 'active' },
      }),
      this.prisma.libIssueRecord.groupBy({
        by: ['status'],
        where: { institute_id },
        _count: { _all: true },
      }),
      this.prisma.libIssueRecord.count({
        where: { institute_id, issue_date: createdRange },
      }),
      this.prisma.libIssueRecord.count({
        where: { institute_id, return_date: createdRange },
      }),
      this.prisma.libFine.aggregate({
        _sum: { amount: true },
        where: { institute_id, status: { in: ['pending', 'partially_paid'] } },
      }),
      this.prisma.libFine.groupBy({
        by: ['status'],
        where: { institute_id, calculated_at: createdRange },
        _count: { _all: true },
        _sum: { amount: true },
      }),
      this.prisma.libReservation.groupBy({
        by: ['status'],
        where: { institute_id },
        _count: { _all: true },
      }),
    ]);

    const statusMap = Object.fromEntries(issuedByStatus.map((r) => [r.status, r._count._all]));
    const reservationMap = Object.fromEntries(reservationsByStatus.map((r) => [r.status, r._count._all]));

    return {
      range: { from: from ?? null, to: to ?? null },
      catalog: {
        total_books: totalBooks,
        total_copies: totalCopies,
        available_copies: availableCopies,
      },
      members: {
        total_members: totalMembers,
        active_members: activeMembers,
      },
      issues: {
        currently_issued: statusMap.issued ?? 0,
        overdue: statusMap.overdue ?? 0,
        lost: statusMap.lost ?? 0,
        issued_in_range: issuedInRange,
        returned_in_range: returnedInRange,
        by_status: issuedByStatus.map((r) => ({ status: r.status, count: r._count._all })),
      },
      reservations: {
        pending: reservationMap.pending ?? 0,
        ready_for_pickup: reservationMap.ready_for_pickup ?? 0,
        by_status: reservationsByStatus.map((r) => ({ status: r.status, count: r._count._all })),
      },
      fines: {
        pending_total: Number(pendingFines._sum.amount ?? 0),
        by_status_in_range: finesByStatus.map((r) => ({
          status: r.status,
          count: r._count._all,
          amount: Number(r._sum.amount ?? 0),
        })),
      },
    };
  }
}
