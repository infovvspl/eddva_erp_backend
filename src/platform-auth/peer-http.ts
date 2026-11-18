/**
 * Which hosts this service may reach over plain http (to the platform's key list, to the LMS). Everything else must be https.
 *
 *   PEER_HTTP_ALLOWED_HOSTS   comma-separated host names or addresses, exact match, no wildcards.
 *                             Unset or empty: loopback only (localhost, 127.0.0.1, ::1).
 *
 * On a private network (compose service names, a private subnet) the list names those hosts on purpose; a host that is
 * not listed can never be reached over http, whatever its address looks like.
 */
export const DEFAULT_PEER_HTTP_ALLOWED_HOSTS = ['127.0.0.1', 'localhost', '::1', '[::1]'];

export function readPeerHttpAllowedHosts(env: NodeJS.ProcessEnv = process.env): string[] {
  const raw = (env.PEER_HTTP_ALLOWED_HOSTS ?? '').trim();
  if (!raw) return [...DEFAULT_PEER_HTTP_ALLOWED_HOSTS];
  const hosts = raw
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  for (const h of hosts) {
    if (/[*\s/@]/.test(h) || h.length > 253 || /^[a-z]+:\/\//.test(h)) {
      throw new Error(`Invalid PEER_HTTP_ALLOWED_HOSTS: "${h}" is not a plain host name or address (no wildcards, schemes or paths)`);
    }
  }
  return hosts;
}
