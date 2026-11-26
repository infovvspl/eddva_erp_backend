import { CliSafetyError, assertMayConnect, describeDatabase, formatTarget, parseCliArgs } from './cli-safety';

describe('describeDatabase', () => {
  it('reads host, port and database, and never keeps the password', () => {
    const t = describeDatabase('postgresql://postgres:s3cret@127.0.0.1:5434/erp_demo?schema=erp');
    expect(t).toEqual({ host: '127.0.0.1', port: '5434', database: 'erp_demo', local: true });
    expect(JSON.stringify(t)).not.toContain('s3cret');
  });

  it.each(['localhost', '127.0.0.1', '[::1]', 'host.docker.internal'])('%s is local', (host) => {
    expect(describeDatabase(`postgresql://u:p@${host}:5432/db`).local).toBe(true);
  });

  it.each([
    'db.abcdefgh.ap-south-1.rds.amazonaws.com',
    '10.0.0.5',
    '127.0.0.2',
    'localhost.evil.com',
    '0.0.0.0',
    'erp-db',
  ])('%s is NOT local', (host) => {
    expect(describeDatabase(`postgresql://u:p@${host}:5432/db`).local).toBe(false);
  });

  it('defaults the port, and refuses a URL that is not one or has no database', () => {
    expect(describeDatabase('postgresql://u:p@localhost/db').port).toBe('5432');
    expect(() => describeDatabase('not a url')).toThrow(CliSafetyError);
    expect(() => describeDatabase('postgresql://u:p@localhost:5432/')).toThrow(/no database/);
  });
});

describe('assertMayConnect', () => {
  const local = describeDatabase('postgresql://u:p@127.0.0.1:5434/erp_demo');
  const remote = describeDatabase('postgresql://u:p@db.x.rds.amazonaws.com:5432/erp_db');

  it('a local database needs no confirmation', () => {
    expect(() => assertMayConnect(local, { confirm: null })).not.toThrow();
  });

  it('a database that is not local is refused without --confirm', () => {
    expect(() => assertMayConnect(remote, { confirm: null })).toThrow(/not a local database/);
    expect(() => assertMayConnect(remote, { confirm: null })).toThrow(/--confirm=erp_db/);
  });

  it.each(['erp_demo', 'ERP_DB', 'erp', 'erp_db ', ''])('refuses a remote database when --confirm is %p (it must be the exact name)', (confirm) => {
    expect(() => assertMayConnect(remote, { confirm })).toThrow(CliSafetyError);
  });

  it('accepts the exact database name', () => {
    expect(() => assertMayConnect(remote, { confirm: 'erp_db' })).not.toThrow();
  });

  it('the error names the host and the database but never the password', () => {
    try {
      assertMayConnect(describeDatabase('postgresql://u:topsecret@db.x.rds.amazonaws.com:5432/erp_db'), { confirm: null });
    } catch (e) {
      expect((e as Error).message).toContain('db.x.rds.amazonaws.com');
      expect((e as Error).message).not.toContain('topsecret');
    }
  });
});

describe('formatTarget', () => {
  it('marks a remote database clearly', () => {
    expect(formatTarget(describeDatabase('postgresql://u:p@127.0.0.1:5434/erp_demo'))).toBe('Database: 127.0.0.1:5434/erp_demo  [local]');
    expect(formatTarget(describeDatabase('postgresql://u:p@db.x.com:5432/erp_db'))).toBe('Database: db.x.com:5432/erp_db  <-- NOT LOCAL');
  });
});

describe('parseCliArgs', () => {
  it('defaults to a dry run', () => {
    expect(parseCliArgs([])).toEqual({ apply: false, confirm: null, lmsList: null });
    expect(parseCliArgs(['--dry-run'])).toEqual({ apply: false, confirm: null, lmsList: null });
  });

  it('writing needs --apply', () => {
    expect(parseCliArgs(['--apply']).apply).toBe(true);
  });

  it('--apply together with --dry-run is an error', () => {
    expect(() => parseCliArgs(['--apply', '--dry-run'])).toThrow(/cannot be used together/);
  });

  it('reads --confirm and --lms-list in both spellings', () => {
    expect(parseCliArgs(['--confirm=erp_db', '--lms-list=a.txt'])).toMatchObject({ confirm: 'erp_db', lmsList: 'a.txt' });
    expect(parseCliArgs(['--confirm', 'erp_db', '--lms-list', 'a.txt'])).toMatchObject({ confirm: 'erp_db', lmsList: 'a.txt' });
  });

  it('rejects anything it does not know (a typo like --aply must not silently mean "dry run" or "apply")', () => {
    expect(() => parseCliArgs(['--aply'])).toThrow(/unknown option/);
    expect(() => parseCliArgs(['--force'])).toThrow(/unknown option/);
  });
});
