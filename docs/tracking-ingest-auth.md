# GPS ingest keys (`POST /api/transport/tracking/ingest/:vehicleId`)

Until 19 Nov 2026 this endpoint, which GPS units call to report a vehicle's position, took **no credentials**. Anyone could write positions for any institute's vehicle, and the answer (404 or 201) revealed which vehicle ids exist.

Now every GPS device has its **own key**. The server stores only the key's SHA-256 hash.

## The key

- **Format:** `gpsd_<device_id>_<43 random characters>`.
- **Sending it:** on every ping, as the header `X-Device-Key: <key>`. `Authorization: Device <key>` also works. The key is **not** read from the URL, because URLs are written to access logs.
- **Scope:** a key works only for the vehicle its device is registered on.
- **Visibility:** the key is shown once, when issued. Nobody can read it back. If it is lost, issue a new one.
- **Rotating** (issuing again) stops the old key immediately. Put the new key in the device at the same time.

## Issuing or rotating a key

**From the admin API (a transport user with `vehicles: manage`, own institute only):**
```
POST /api/transport/tracking/gps-devices/<device id>/ingest-key
→ { device_id, vehicle_id, secret, issued_at, how_to_use }
```
`GET /api/transport/tracking/vehicles/<vehicle id>/gps-devices` shows `has_ingest_secret` and `ingest_secret_issued_at` for each device, never the key or its hash.

**From the server's command line:**
```
npm run gps-device-key -- list  [--institute <institute id>]          # which devices still have NO KEY
npm run gps-device-key -- issue --institute <institute id> --device <device id>
# built code: node dist/transport/tracking/cli/gps-device-key.js <same arguments>
```
Both ways write an audit row (`issue_ingest_key` / `rotate_ingest_key`), without the key.

## The switch: `TRACKING_INGEST_AUTH`

| Value | What happens to a ping without a valid key |
|---|---|
| `off` | Accepted, as before this change. |
| **`log` (default)** | Accepted, and a warning is logged: `GPS ping for vehicle <id> accepted without a valid device key (missing \| invalid \| wrong_vehicle) from <address>`. The key itself is never logged. |
| `enforce` | **401** "Device key missing or invalid". The answer is the same for every reason, and it comes before the vehicle is looked up, so vehicle ids can't be probed. |

An unknown value counts as `log`, never as `off`. The setting is read on every request, so changing it takes only a restart.

## Rate limit: `TRACKING_INGEST_RATE_PER_MIN`

- Pings allowed per vehicle per client address per minute. The default is **60**; `0` turns the limit off.
- Above the limit the endpoint answers **429** with `Retry-After` (in seconds). A GPS unit normally pings every 5–30 s, so 60 leaves plenty of room.
- **Client address:** taken from nginx's `X-Forwarded-For`, but only when the request comes from the local proxy (127.0.0.1). A request that reaches the app directly can't choose its address.
- The counter is in memory, which is right for the single ERP process we run. Move it to Redis before running more than one instance.

## Rollout

1. Deploy with the default `log`. Nothing changes for the devices; the log starts showing every ping without a valid key.
2. `npm run gps-device-key -- list` shows the devices with **NO KEY**. Issue a key for each one and configure the device to send `X-Device-Key`.
3. Watch the log. When no "accepted without a valid device key" lines appear for a few days, every device is sending its key.
4. Set `TRACKING_INGEST_AUTH=enforce` and restart.

**Rollback:** set `TRACKING_INGEST_AUTH=log` (or `off`) and restart.

The migration only adds two nullable columns to `transport_vehicle_gps_devices` (`ingest_secret_hash`, `ingest_secret_issued_at`). Nothing existing changes, and rolling back the code needs no database change.

## Tests

- `src/transport/tracking/tracking-ingest-auth.db.spec.ts` uses a real PostgreSQL and the real HTTP stack. It needs `ERP_TEST_DATABASE_URL`, a local `*_test` database. It covers:
  - enforce: no key, a wrong key, or another vehicle's key → 401, nothing written;
  - the right key → 201;
  - an unknown vehicle → 401, not 404;
  - log: accepted, with a warning that names the reason and never the key;
  - off: unchanged;
  - rotation;
  - issuing limited to the institute;
  - the hash never appears in device lists;
  - the 429 rate limit.
- `src/transport/tracking/ingest-auth/ingest-auth.spec.ts` needs no database: the key format, the hash match, the headers read, the settings, the rate-limit window and the client address.

## Open question for whoever configures the units

Some cheap GPS trackers can't send custom HTTP headers. If ours can't, tell us **before** switching to `enforce`. The options are a small relay, or a per-device path token; the second needs a decision, because a URL token ends up in access logs.
