import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { requireInstituteId } from '../../common/utils/require-institute.util';
import type { Where } from '../../platform-auth/scope-filter';

/**
 * All metrics are computed via COUNT/GROUP BY aggregate queries — never by
 * loading full record sets into application memory.
 */
@Injectable()
export class DashboardService {
  constructor(private readonly prisma: PrismaService) {}

  /** `scope` is the caller's branch filter (a platform token): the counts are then for their branch only. */
  async getSummary(instituteId: string, scope: Where = {}) {
    const institute_id = requireInstituteId(instituteId);
    const base = { AND: [{ institute_id }, scope] };

    const [total, active, byType, byStatus, byDepartmentRaw] = await Promise.all([
      this.prisma.staffMember.count({ where: base }),
      this.prisma.staffMember.count({ where: { AND: [{ institute_id }, scope], status: 'active' } }),
      this.prisma.staffMember.groupBy({
        by: ['staff_type'],
        where: { AND: [{ institute_id }, scope], status: 'active' },
        _count: { _all: true },
      }),
      this.prisma.staffMember.groupBy({
        by: ['status'],
        where: base,
        _count: { _all: true },
      }),
      this.prisma.staffMember.groupBy({
        by: ['department_id'],
        where: { AND: [{ institute_id }, scope], status: 'active' },
        _count: { _all: true },
      }),
    ]);

    const departmentIds = byDepartmentRaw.map((r) => r.department_id).filter((id): id is number => id !== null);
    const departments = await this.prisma.staffDepartment.findMany({
      where: { department_id: { in: departmentIds }, institute_id },
    });
    const deptMap = new Map(departments.map((d) => [d.department_id, d.name]));

    return {
      total_staff: total,
      active_staff: active,
      by_type: byType.map((r) => ({ staff_type: r.staff_type, count: r._count._all })),
      by_status: byStatus.map((r) => ({ status: r.status, count: r._count._all })),
      by_department: byDepartmentRaw.map((r) => ({
        department_id: r.department_id,
        department: r.department_id === null ? 'Unassigned' : (deptMap.get(r.department_id) ?? 'Unknown'),
        count: r._count._all,
      })),
    };
  }
}
