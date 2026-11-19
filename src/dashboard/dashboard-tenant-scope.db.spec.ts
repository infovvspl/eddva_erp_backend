import { PrismaClient } from '@prisma/client';
import { DashboardService } from './dashboard.service';
import { DashboardService as LibraryDashboardService } from '../library/dashboard/dashboard.service';
import { DashboardService as SportsDashboardService } from '../sports/dashboard/dashboard.service';
import type { PrismaService } from '../prisma/prisma.service';

type LibrarySummary = Awaited<
  ReturnType<LibraryDashboardService['getSummary']>
>;
type SportsSummary = Awaited<ReturnType<SportsDashboardService['getSummary']>>;

/**
 * GET /api/dashboard/summary against a REAL PostgreSQL: institute A must never see institute B's library or sports counts.
 * Before this fix the library and sports parts counted every row of every institute.
 *
 * OFF unless ERP_TEST_DATABASE_URL is set, and it refuses anything but a LOCAL database whose name ends in _test, because it
 * empties the library and sports tables. Prepare with:
 *   createdb erp_tenantscope_test ; DATABASE_URL=<url> npx prisma migrate deploy
 *   ERP_TEST_DATABASE_URL=<url> npx jest --runInBand src/dashboard/dashboard-tenant-scope.db.spec.ts
 */
const url = process.env.ERP_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
jest.setTimeout(60_000);

const A = 'inst-scope-a';
const B = 'inst-scope-b';
const C = 'inst-scope-c'; // has no data at all

const LIB_TABLES = [
  'library_fine_payments',
  'library_fines',
  'library_reservations',
  'library_issue_records',
  'library_book_copies',
  'library_books',
  'library_members',
  'library_categories',
  'library_users',
];
const SPORTS_TABLES = [
  'sports_awards',
  'sports_fixtures',
  'sports_tournament_teams',
  'sports_tournaments',
  'sports_records',
  'sports_house_standings',
  'sports_houses',
  'sports_participants',
  'sports_sports',
];

function assertLocalTestDatabase(raw: string): void {
  const u = new URL(raw);
  const database = u.pathname.replace(/^\//, '');
  const local = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(u.hostname);
  if (!local || !database.endsWith('_test')) {
    throw new Error(
      `ERP_TEST_DATABASE_URL must be a LOCAL database whose name ends in _test (got ${u.hostname}/${database})`,
    );
  }
}

suite(
  'ERP dashboard summary is limited to the caller institute (real PostgreSQL)',
  () => {
    let prisma: PrismaClient;
    let library: LibraryDashboardService;
    let sports: SportsDashboardService;

    const tableNames = async (): Promise<Set<string>> =>
      new Set(
        (
          await prisma.$queryRawUnsafe<{ tablename: string }[]>(
            `SELECT tablename FROM pg_tables WHERE schemaname = current_schema()`,
          )
        ).map((r) => r.tablename),
      );

    const truncate = async () => {
      const existing = await tableNames();
      const tables = [...LIB_TABLES, ...SPORTS_TABLES];
      const missing = tables.filter((t) => !existing.has(t));
      if (missing.length)
        throw new Error(
          `tables missing from the test database (run prisma migrate deploy): ${missing.join(', ')}`,
        );
      await prisma.$executeRawUnsafe(
        `TRUNCATE ${tables.map((t) => `"${t}"`).join(', ')} RESTART IDENTITY CASCADE`,
      );
    };

    /** n of everything the two summaries count, all belonging to `inst` (null = a legacy row with no institute). */
    const seed = async (inst: string | null, n: number, tag: string) => {
      const institute_id = inst;
      const day = new Date('2026-11-10');
      const later = new Date('2026-12-10');

      // ── library ──
      const category = await prisma.libCategory.create({
        data: { institute_id, name: `Cat ${tag}` },
      });
      // library_users has no institute column (the librarian account is the module's own login): it is never counted.
      const librarian = await prisma.libUser.create({
        data: { name: `Librarian ${tag}`, role: 'librarian' },
      });
      for (let i = 0; i < n; i++) {
        const book = await prisma.libBook.create({
          data: {
            institute_id,
            title: `Book ${tag}${i}`,
            author: 'A',
            category_id: category.category_id,
          },
        });
        const copy = await prisma.libBookCopy.create({
          data: {
            institute_id,
            book_id: book.book_id,
            barcode: `BC-${tag}${i}`,
            accession_number: `AC-${tag}${i}`,
          },
        });
        const member = await prisma.libMember.create({
          data: {
            institute_id,
            name: `Member ${tag}${i}`,
            member_type: 'student',
            library_card_number: `LC-${tag}${i}`,
            status: 'active',
          },
        });
        const issue = await prisma.libIssueRecord.create({
          data: {
            institute_id,
            copy_id: copy.copy_id,
            member_id: member.member_id,
            issue_date: day,
            due_date: later,
            issued_by: librarian.user_id,
            fine_per_day: 1,
          },
        });
        await prisma.libFine.create({
          data: {
            institute_id,
            issue_id: issue.issue_id,
            member_id: member.member_id,
            reason: 'overdue',
            amount: 10,
          },
        });
        await prisma.libReservation.create({
          data: {
            institute_id,
            book_id: book.book_id,
            member_id: member.member_id,
            reserved_date: day,
            expiry_date: later,
          },
        });
      }

      // ── sports ──
      const sport = await prisma.sportsSport.create({
        data: { institute_id, name: `Sport ${tag}`, category: 'team' },
      });
      for (let i = 0; i < n; i++) {
        await prisma.sportsParticipant.create({
          data: { institute_id, name: `Player ${tag}${i}` },
        });
        const house = await prisma.sportsHouse.create({
          data: { institute_id, name: `House ${tag}${i}` },
        });
        await prisma.sportsHouseStanding.create({
          data: {
            institute_id,
            house_id: house.house_id,
            academic_year: '2026-27',
            total_points: i,
            rank: i + 1,
          },
        });
        const tournament = await prisma.sportsTournament.create({
          data: {
            institute_id,
            name: `Cup ${tag}${i}`,
            sport_id: sport.sport_id,
            start_date: day,
            end_date: later,
            status: 'ongoing',
          },
        });
        const teamA = await prisma.sportsTournamentTeam.create({
          data: {
            institute_id,
            tournament_id: tournament.tournament_id,
            team_name: `T1 ${tag}${i}`,
          },
        });
        const teamB = await prisma.sportsTournamentTeam.create({
          data: {
            institute_id,
            tournament_id: tournament.tournament_id,
            team_name: `T2 ${tag}${i}`,
          },
        });
        await prisma.sportsFixture.create({
          data: {
            institute_id,
            tournament_id: tournament.tournament_id,
            round: 'R1',
            team_a_id: teamA.tournament_team_id,
            team_b_id: teamB.tournament_team_id,
            scheduled_date: day,
          },
        });
        await prisma.sportsRecord.create({
          data: {
            institute_id,
            sport_id: sport.sport_id,
            record_type: 'milestone',
            description: `Record ${tag}${i}`,
            value: '1',
            achieved_date: day,
          },
        });
        await prisma.sportsAward.create({
          data: {
            institute_id,
            tournament_id: tournament.tournament_id,
            award_type: 'gold',
            issued_date: day,
          },
        });
      }
    };

    const expectLibrary = (
      s: Awaited<ReturnType<LibraryDashboardService['getSummary']>>,
      n: number,
    ) => {
      expect(s.catalog).toEqual({
        total_books: n,
        total_copies: n,
        available_copies: n,
      });
      expect(s.members).toEqual({ total_members: n, active_members: n });
      expect(s.issues.currently_issued).toBe(n);
      expect(s.reservations.pending).toBe(n);
      expect(s.fines.pending_total).toBe(10 * n);
    };
    const expectSports = (
      s: Awaited<ReturnType<SportsDashboardService['getSummary']>>,
      n: number,
      tag: string,
    ) => {
      expect(s.participants.total).toBe(n);
      expect(s.houses.total).toBe(n);
      expect(s.houses.standings).toHaveLength(n);
      for (const st of s.houses.standings)
        expect(st.house.startsWith(`House ${tag}`)).toBe(true);
      expect(s.tournaments.ongoing).toBe(n);
      expect(s.fixtures.by_status.reduce((sum, r) => sum + r.count, 0)).toBe(n);
      expect(s.records_and_awards.total_records).toBe(n);
      expect(s.records_and_awards.total_awards).toBe(n);
      for (const r of s.records_and_awards.recent_records)
        expect(r.description.startsWith(`Record ${tag}`)).toBe(true);
    };

    beforeAll(async () => {
      assertLocalTestDatabase(url!);
      prisma = new PrismaClient({ datasourceUrl: url });
      library = new LibraryDashboardService(prisma as unknown as PrismaService);
      sports = new SportsDashboardService(prisma as unknown as PrismaService);
      await truncate();
      await seed(A, 2, 'a');
      await seed(B, 3, 'b');
      await seed(null, 1, 'n'); // legacy rows with no institute: nobody's
    });
    afterAll(async () => {
      await truncate();
      await prisma.$disconnect();
    });

    /** The all-modules service with the REAL library and sports summaries; every other module answers {}. */
    const buildAggregator = () => {
      const other = {
        getSummary: () => Promise.resolve({}),
        summary: () => Promise.resolve({}),
      };
      return new DashboardService(
        other as never,
        other as never,
        other as never,
        library,
        sports,
        other as never,
        other as never,
        other as never,
        other as never,
        other as never,
        other as never,
      );
    };

    it('library: each institute sees only its own figures', async () => {
      expectLibrary(await library.getSummary(A), 2);
      expectLibrary(await library.getSummary(B), 3);
      expectLibrary(await library.getSummary(C), 0);
    });

    it('sports: each institute sees only its own figures', async () => {
      expectSports(await sports.getSummary(A), 2, 'a');
      expectSports(await sports.getSummary(B), 3, 'b');
      expectSports(await sports.getSummary(C), 0, 'c');
    });

    it('GET /api/dashboard/summary (the aggregator) gives institute A only A, and B only B', async () => {
      const aggregator = buildAggregator();
      const forA = await aggregator.getSummary({ id: 'u-a', instituteId: A });
      const forB = await aggregator.getSummary({ id: 'u-b', instituteId: B });
      expectLibrary(forA.library as LibrarySummary, 2);
      expectSports(forA.sports as SportsSummary, 2, 'a');
      expectLibrary(forB.library as LibrarySummary, 3);
      expectSports(forB.sports as SportsSummary, 3, 'b');
    });

    it('no institute on the session: refused, never a count across every institute', async () => {
      await expect(library.getSummary('')).rejects.toThrow(
        'No institute is associated with this session',
      );
      await expect(
        sports.getSummary(undefined as unknown as string),
      ).rejects.toThrow('No institute is associated with this session');
      const aggregator = buildAggregator();
      const none = await aggregator.getSummary({ id: 'u-x' });
      expect(none.library).toEqual({
        error: 'No institute is associated with this session',
      });
      expect(none.sports).toEqual({
        error: 'No institute is associated with this session',
      });
    });
  },
);
