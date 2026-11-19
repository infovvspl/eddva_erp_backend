import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { requireInstituteId } from '../../common/utils/require-institute.util';

/**
 * The sports summary in the shape the ERP web's all-modules dashboard reads (participants, tournaments, houses,
 * fixtures, records and awards). Every figure is limited to ONE institute: the sports tables carry institute_id,
 * and a missing institute is refused (requireInstituteId) instead of becoming a count across every institute.
 * The sports module's own page uses SportsDashboardService (GET api/sports/dashboard/summary).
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
    const [
      totalParticipants,
      totalHouses,
      tournamentsByStatus,
      startedInRange,
      fixturesByStatus,
      totalRecords,
      recentRecords,
      totalAwards,
      latestStandingsRaw,
    ] = await Promise.all([
      this.prisma.sportsParticipant.count({ where: { institute_id } }),
      this.prisma.sportsHouse.count({ where: { institute_id } }),
      this.prisma.sportsTournament.groupBy({
        by: ['status'],
        where: { institute_id },
        _count: { _all: true },
      }),
      this.prisma.sportsTournament.count({
        where: { institute_id, start_date: this.dateRange(from, to) },
      }),
      this.prisma.sportsFixture.groupBy({
        by: ['status'],
        where: { institute_id },
        _count: { _all: true },
      }),
      this.prisma.sportsRecord.count({ where: { institute_id } }),
      this.prisma.sportsRecord.findMany({
        where: { institute_id },
        take: 5,
        orderBy: { achieved_date: 'desc' },
        select: { record_id: true, description: true, value: true, achieved_date: true },
      }),
      this.prisma.sportsAward.count({ where: { institute_id } }),
      this.prisma.sportsHouseStanding.findMany({
        where: { institute_id },
        orderBy: [{ academic_year: 'desc' }, { rank: 'asc' }],
        include: { house: { select: { name: true, color_code: true } } },
      }),
    ]);

    const tournamentStatusMap = Object.fromEntries(tournamentsByStatus.map((r) => [r.status, r._count._all]));
    const latestYear = latestStandingsRaw[0]?.academic_year;
    const standings = latestStandingsRaw
      .filter((s) => s.academic_year === latestYear)
      .map((s) => ({ house: s.house.name, color: s.house.color_code, total_points: s.total_points, rank: s.rank }));

    return {
      range: { from: from ?? null, to: to ?? null },
      participants: { total: totalParticipants },
      tournaments: {
        ongoing: tournamentStatusMap.ongoing ?? 0,
        upcoming: tournamentStatusMap.upcoming ?? 0,
        completed: tournamentStatusMap.completed ?? 0,
        started_in_range: startedInRange,
        by_status: tournamentsByStatus.map((r) => ({ status: r.status, count: r._count._all })),
      },
      houses: {
        total: totalHouses,
        academic_year: latestYear ?? null,
        standings,
      },
      fixtures: {
        by_status: fixturesByStatus.map((r) => ({ status: r.status, count: r._count._all })),
      },
      records_and_awards: {
        total_records: totalRecords,
        total_awards: totalAwards,
        recent_records: recentRecords,
      },
    };
  }
}
