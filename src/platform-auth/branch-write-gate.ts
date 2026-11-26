import { Injectable, UnprocessableEntityException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { PlatformTenantUnavailableError } from './platform-tenant.resolver';

export const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export const isWrite = (method: string | undefined): boolean => !SAFE_METHODS.has((method ?? 'GET').toUpperCase());

/**
 * A closed branch is read-only: nothing may be written into it, while everything in it stays readable.
 *
 * The status is read FRESH from the database on every check (never from the 60-second tenant cache), so closing a branch takes
 * effect on the next write. The guard calls this for a write that names a branch up front; a handler that finds the branch only
 * after loading a record (an update by id) calls `assertWritable` itself with that record's ERP branch id.
 */
@Injectable()
export class BranchWriteGate {
  constructor(private readonly prisma: PrismaService) {}

  /** Throws 422 BRANCH_CLOSED when the ERP branch is CLOSED. A branch that does not exist is not this gate's concern. */
  async assertWritable(erpBranchId: string): Promise<void> {
    let status: string | undefined;
    try {
      status = (await this.prisma.erpBranch.findUnique({ where: { id: erpBranchId }, select: { status: true } }))?.status;
    } catch (e) {
      throw new PlatformTenantUnavailableError(e);
    }
    if (status === 'CLOSED') {
      throw new UnprocessableEntityException({ message: 'This branch is closed; it is read-only.', error: 'BRANCH_CLOSED' });
    }
  }
}
