import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { BranchWriteGate } from '../../platform-auth/branch-write-gate';
import { AdmActor, admScopeOf } from './adm-actor';
import { AdmissionLookupService } from './admission-lookup.service';

/**
 * The one place that decides whether the caller may reach an application, for everything that hangs off an application
 * (documents, fees, interviews, offers, payments, confirmations).
 *
 * - `read`: the application, only if it is inside the caller's branches (another branch's, or a whole-institute one the caller's
 *   grants do not reach, is a 404 exactly like one that does not exist).
 * - `write`: the same, and the application's branch must be open (a closed branch is read-only: 422).
 * - `lock`: `write` that also takes the row lock held until the surrounding transaction ends (money and confirmation steps).
 * - `where`: the filter to add to a list of records that belong to an application.
 *
 * A module-login actor has no scope function, so for them every one of these behaves exactly as before.
 */
@Injectable()
export class AdmissionScopeService {
  constructor(
    private readonly lookup: AdmissionLookupService,
    private readonly gate: BranchWriteGate,
  ) {}

  where(actor: AdmActor) {
    return admScopeOf(actor, 'AdmissionApplication');
  }

  read(actor: AdmActor, applicationId: number, tx?: Prisma.TransactionClient) {
    return this.lookup.application(actor.institute_id, applicationId, tx, this.where(actor));
  }

  async write(actor: AdmActor, applicationId: number, tx?: Prisma.TransactionClient) {
    const application = await this.read(actor, applicationId, tx);
    if (application.branch_id) await this.gate.assertWritable(application.branch_id);
    return application;
  }

  async lock(actor: AdmActor, applicationId: number, tx: Prisma.TransactionClient) {
    const application = await this.lookup.lockApplication(actor.institute_id, applicationId, tx, this.where(actor));
    if (application.branch_id) await this.gate.assertWritable(application.branch_id);
    return application;
  }
}
