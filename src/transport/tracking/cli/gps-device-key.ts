/**
 * GPS device ingest keys from the command line (the server, without a browser).
 *
 *   npm run gps-device-key -- list  [--institute <institute id>]
 *   npm run gps-device-key -- issue --institute <institute id> --device <device id>
 *
 * Built code: node dist/transport/tracking/cli/gps-device-key.js <same arguments>
 *
 * `issue` creates the device's key, or replaces it (the old key stops at once), prints it ONCE and writes an audit row.
 * `list` shows every device with whether it has a key, so you know which devices still need one before enforce.
 * Uses DATABASE_URL and prints which database it talks to before doing anything.
 */
import { PrismaClient } from '@prisma/client';
import { AuditService } from '../../../audit/audit.service';
import { TransportAuditService } from '../../common/transport-audit.service';
import { issueDeviceKey } from '../ingest-auth/device-keys';

const args = process.argv.slice(2);
const command = args[0];
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

function databaseLabel(raw: string | undefined): string {
  if (!raw) return '(DATABASE_URL is not set)';
  try {
    const u = new URL(raw);
    return `${u.hostname}:${u.port || 5432}${u.pathname}${u.searchParams.get('schema') ? ` (schema ${u.searchParams.get('schema')})` : ''}`;
  } catch {
    return '(unreadable DATABASE_URL)';
  }
}

async function main(): Promise<number> {
  if (command !== 'list' && command !== 'issue') {
    console.log(
      'Usage:\n  gps-device-key list  [--institute <id>]\n  gps-device-key issue --institute <id> --device <device id>',
    );
    return 2;
  }
  if (!process.env.DATABASE_URL) {
    console.error('DATABASE_URL is not set.');
    return 2;
  }
  console.log(`Database: ${databaseLabel(process.env.DATABASE_URL)}`);
  const prisma = new PrismaClient();
  try {
    if (command === 'list') {
      const institute = opt('institute');
      const devices = await prisma.transportGpsDevice.findMany({
        where: institute ? { vehicle: { institute_id: institute } } : {},
        select: {
          device_id: true,
          device_serial: true,
          ingest_secret_hash: true,
          ingest_secret_issued_at: true,
          vehicle: {
            select: {
              vehicle_id: true,
              registration_number: true,
              institute_id: true,
            },
          },
        },
        orderBy: { device_id: 'asc' },
      });
      for (const d of devices) {
        const key = d.ingest_secret_hash
          ? `key issued ${d.ingest_secret_issued_at?.toISOString() ?? ''}`
          : 'NO KEY';
        console.log(
          `device ${d.device_id}\t${d.device_serial}\tvehicle ${d.vehicle.vehicle_id} ${d.vehicle.registration_number}\tinstitute ${d.vehicle.institute_id}\t${key}`,
        );
      }
      const missing = devices.filter((d) => !d.ingest_secret_hash).length;
      console.log(`${devices.length} device(s), ${missing} without a key.`);
      return 0;
    }

    const institute = opt('institute');
    const device = Number(opt('device'));
    if (!institute || !Number.isSafeInteger(device) || device <= 0) {
      console.error('issue needs --institute <id> and --device <device id>.');
      return 2;
    }
    const audit = new TransportAuditService(
      prisma as never,
      new AuditService(prisma as never),
    );
    const result = await issueDeviceKey(
      prisma,
      audit,
      institute,
      device,
      undefined,
      'cli',
    );
    console.log(
      `Device ${result.device_id} (vehicle ${result.vehicle_id}): key issued ${result.issued_at.toISOString()}.`,
    );
    console.log(`Key (shown once, put it in the device now): ${result.secret}`);
    console.log(result.how_to_use);
    return 0;
  } catch (e) {
    console.error(`Failed: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  } finally {
    await prisma.$disconnect();
  }
}

// exitCode, not process.exit(): lets Prisma close its connection cleanly first
void main().then((code) => {
  process.exitCode = code;
});
