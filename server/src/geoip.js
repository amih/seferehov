// Where an IP address is, roughly (country and city), from a GeoIP file on this server:
// DB-IP's free "IP to City Lite" (CC BY 4.0, https://db-ip.com), refreshed monthly by
// deploy/geoip-refresh.sh. Readers' IPs never go to an outside service. No file: null.
import { stat } from 'node:fs/promises';
import maxmind from 'maxmind';

const PATH = process.env.GEOIP_DB || '';
let reader = null, openedMtime = 0, checkedAt = 0;

async function current() {
  if (!PATH) return null;
  if (Date.now() - checkedAt < 3600_000 && reader) return reader;
  checkedAt = Date.now();
  try {
    const { mtimeMs } = await stat(PATH);
    if (!reader || mtimeMs !== openedMtime) { reader = await maxmind.open(PATH); openedMtime = mtimeMs; }
  } catch { reader = null; }
  return reader;
}

// Loopback and private networks have no place.
export const isPrivateIp = (ip) => !ip || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|::1$|f[cd]|fe80:|::ffff:(127|10|192\.168)\.)/i.test(ip);

// A record from the file → { cc, country, region, city, lat, lon }.
export function placeOf(r) {
  if (!r) return null;
  const en = (x) => x?.names?.en ?? null;
  const out = { cc: r.country?.iso_code ?? null, country: en(r.country), region: en(r.subdivisions?.[0]), city: en(r.city),
    lat: r.location?.latitude ?? null, lon: r.location?.longitude ?? null };
  return out.cc || out.city ? out : null;
}

export async function geoOf(ip) {
  if (isPrivateIp(ip)) return null;
  try { return placeOf((await current())?.get(ip)); } catch { return null; }
}

// "Tel Aviv, Israel" or "?".
export const geoText = (g) => (g ? [g.city, g.region !== g.city ? g.region : null, g.country ?? g.cc].filter(Boolean).join(', ') : 'unknown');
