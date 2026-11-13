/**
 * Safety rules shared by the backfill and verify scripts (prisma/backfill/erp-tenants-*.ts).
 *
 *  1. The database host is printed BEFORE anything connects.
 *  2. A database that is not on this machine is refused unless --confirm=<that database's name> is given.
 *  3. Writing needs --apply. The default is a dry run that changes nothing.
 * These scripts are never run against RDS by the people who wrote them; the rules exist so nobody does it by accident.
 */
export interface DatabaseTarget {
  host: string;
  port: string;
  database: string;
  local: boolean;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', 'host.docker.internal']);

export class CliSafetyError extends Error {}

export function describeDatabase(url: string): DatabaseTarget {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new CliSafetyError('DATABASE_URL is not a valid URL');
  }
  const database = decodeURIComponent(u.pathname.replace(/^\//, ''));
  if (!database) throw new CliSafetyError('DATABASE_URL names no database');
  return { host: u.hostname, port: u.port || '5432', database, local: LOCAL_HOSTS.has(u.hostname) };
}

export interface CliOptions {
  apply: boolean;
  confirm: string | null;
  lmsList: string | null;
}

export function parseCliArgs(argv: readonly string[]): CliOptions {
  let apply = false;
  let dryRun = false;
  let confirm: string | null = null;
  let lmsList: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--apply') apply = true;
    else if (a === '--dry-run') dryRun = true;
    else if (a.startsWith('--confirm=')) confirm = a.slice('--confirm='.length);
    else if (a === '--confirm') confirm = argv[++i] ?? '';
    else if (a.startsWith('--lms-list=')) lmsList = a.slice('--lms-list='.length);
    else if (a === '--lms-list') lmsList = argv[++i] ?? '';
    else throw new CliSafetyError(`unknown option "${a}". Options: --dry-run (default), --apply, --confirm=<database name>, --lms-list=<file>`);
  }
  if (apply && dryRun) throw new CliSafetyError('--apply and --dry-run cannot be used together');
  return { apply, confirm, lmsList };
}

/** Throws unless the database is local, or --confirm names exactly this database. */
export function assertMayConnect(target: DatabaseTarget, options: Pick<CliOptions, 'confirm'>): void {
  if (target.local) return;
  if (options.confirm !== target.database) {
    throw new CliSafetyError(
      `refusing to use ${target.host}:${target.port}/${target.database}: it is not a local database. ` +
        `If you really mean it, run again with --confirm=${target.database} (the exact database name).`,
    );
  }
}

export function formatTarget(t: DatabaseTarget): string {
  return `Database: ${t.host}:${t.port}/${t.database}${t.local ? '  [local]' : '  <-- NOT LOCAL'}`;
}
