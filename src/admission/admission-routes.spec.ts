import 'reflect-metadata';
import { METHOD_METADATA } from '@nestjs/common/constants';
import { PERMISSION_MODULES } from '../platform-auth/contract/permission-modules';
import { PLATFORM_PERMISSION_METADATA } from '../platform-auth/require-platform-permission';
import { ApplicantsController } from './applicants/applicants.controller';
import { ApplicationFeesController } from './application-fees/application-fees.controller';
import { FeeStructuresController, ApplicationPaymentsController, PaymentsController } from './fees/fees.controller';
import { ApplicationOffersController, OffersController } from './offers/offers.controller';
import { ApplicationsController } from './applications/applications.controller';
import { AdmissionAuthController } from './auth/admission-auth.controller';
import { ConfirmationsController, ApplicationConfirmationController } from './confirmations/confirmations.controller';
import { DashboardController } from './dashboard/dashboard.controller';
import { DocumentsController } from './documents/documents.controller';
import { EnquiriesController } from './enquiries/enquiries.controller';
import { InterviewsController } from './interviews/interviews.controller';
import { MeritListsController } from './merit-lists/merit-lists.controller';
import { AdmissionNotificationsController } from './notifications/admission-notifications.controller';
import { ProgramsController } from './programs/programs.controller';
import { ReportsController } from './reports/reports.controller';
import { SessionsController } from './sessions/sessions.controller';
import { TestsController } from './tests/tests.controller';

/**
 * Admission, first slice (enquiries, applicants, applications; programs and sessions read-only): the routes that accept a platform
 * token each ask for a platform permission of module erp.admission, so a branch-scoped platform user can never reach one by
 * accident. Everything else in the module (documents, fees, tests, interviews, merit lists, offers, confirmations, reports, the
 * dashboard, roles, login) stays on the module login only until its slice.
 */
const WIRED = [TestsController, MeritListsController, ReportsController, DashboardController, AdmissionNotificationsController, EnquiriesController, ApplicantsController, ApplicationsController, ProgramsController, SessionsController, DocumentsController, ApplicationFeesController, InterviewsController, ApplicationOffersController, OffersController, ApplicationConfirmationController, ConfirmationsController, FeeStructuresController, ApplicationPaymentsController, PaymentsController];
const LEGACY_ONLY = [AdmissionAuthController];
/** Routes in a wired controller that are deliberately not open to platform tokens yet: pushing a confirmed admission to the LMS runs as the module login. */
const NOT_YET: string[] = ['ConfirmationsController.syncLms'];

type Req = { key: string; scope?: string; anyBranch?: boolean; branchFrom?: unknown };
const routesOf = (controllers: Array<new (...a: never[]) => unknown>) =>
  controllers.flatMap((c) =>
    Object.getOwnPropertyNames(c.prototype)
      .filter((n) => n !== 'constructor' && Reflect.getMetadata(METHOD_METADATA, (c.prototype as Record<string, unknown>)[n] as object) !== undefined)
      .map((n) => {
        const fn = (c.prototype as Record<string, unknown>)[n] as object;
        return { id: `${c.name}.${n}`, controller: c.name, handler: n, method: Reflect.getMetadata(METHOD_METADATA, fn) as number, req: Reflect.getMetadata(PLATFORM_PERMISSION_METADATA, fn) as Req | undefined };
      }),
  );
const all = routesOf(WIRED as never);
const open = all.filter((r) => !NOT_YET.includes(r.id));

describe('Admission routes and platform permissions (the whole module except sign-in, roles and the push to the LMS)', () => {
  it('there are routes to check (the controllers were found)', () => expect(all.length).toBeGreaterThanOrEqual(30));

  it.each(open.map((r) => [r.id, r]))('%s asks for a platform permission that exists in the contract and belongs to erp.admission', (_n, r) => {
    const route = r as (typeof all)[number];
    expect(route.req).toBeDefined();
    const entry = PERMISSION_MODULES[route.req!.key];
    expect(entry).toBeDefined();
    expect(entry.module).toBe('erp.admission');
  });

  it('the routes not open to platform tokens carry no key (a platform token is refused there), and the list is exactly what is written above', () => {
    const noKey = all.filter((r) => r.req === undefined).map((r) => r.id).sort();
    expect(noKey).toEqual([...NOT_YET].sort());
  });

  it('changing the programs and sessions (institute-wide lists) needs the config key at the whole-institute scope; reading them needs the view key of any branch', () => {
    for (const r of all.filter((x) => x.controller === 'ProgramsController' || x.controller === 'SessionsController' || x.controller === 'FeeStructuresController')) {
      if (r.method === 0) expect(r.req).toMatchObject({ scope: 'branch', anyBranch: true });
      else expect(r.req).toMatchObject({ key: 'erp.admission.config.manage', scope: 'all' });
    }
  });

  it('the notification log (its rows carry no branch) is read only with a whole-institute grant', () => {
    const route = all.find((r) => r.id === 'AdmissionNotificationsController.findAll')!;
    expect(route.req).toMatchObject({ key: 'erp.admission.notification.view', scope: 'all' });
  });

  it('starting an enquiry, an applicant or an application can name a branch; every other route is filtered by branch, never tenant-level by accident', () => {
    const creates = ['EnquiriesController.create', 'ApplicantsController.create', 'ApplicationsController.create', 'TestsController.create', 'MeritListsController.create'].map((id) => open.find((r) => r.id === id)!);
    for (const r of creates) expect(r.req).toMatchObject({ branchFrom: { body: 'branch_id' }, anyBranch: true });
    for (const r of open.filter((x) => !creates.includes(x) && x.controller !== 'ProgramsController' && x.controller !== 'SessionsController' && x.controller !== 'FeeStructuresController' && x.controller !== 'AdmissionNotificationsController')) {
      expect(r.req!.anyBranch).toBe(true);
      expect(r.req!.scope).toBe('branch');
    }
  });

  it('reading is never behind a manage key, and changing is never behind a view key', () => {
    for (const r of open) {
      const action = r.req!.key.split('.').pop();
      if (r.method === 0) expect(['view', 'export']).toContain(action); // GET (a spreadsheet download is a read)
      else expect(['view']).not.toContain(action);
    }
  });

  it('the routes left on the module login only carry no platform permission (a platform token cannot reach them by accident)', () => {
    for (const r of routesOf(LEGACY_ONLY as never)) expect(r.req).toBeUndefined();
  });
});
