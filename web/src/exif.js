// When and where a photo was taken, from its EXIF (Ami, 1 Dec 2026): read on the phone before
// the app re-encodes a picked photo (the canvas drops all EXIF), and sent with the upload as
// taken_at, photo_lat and photo_lon (server/src/photoplace.js). Only the JPEG's APP1 segment is
// read, from the first 256 KB of the file: DateTimeOriginal (+ OffsetTimeOriginal) and GPS.
// HEIC, PNG or a photo without EXIF (screenshots, many messaging apps, iPhone picks without full
// photo access) give nothing, and the upload goes as before.

const HEAD_BYTES = 256 * 1024;

// An ArrayBuffer (the start of a file) → { takenAt, lat, lon } (each null when missing).
// takenAt: 'YYYY-MM-DDTHH:MM:SS' plus the offset ('+02:00') when the camera wrote one.
export function parseExif(buffer) {
  const none = { takenAt: null, lat: null, lon: null };
  const v = new DataView(buffer);
  if (v.byteLength < 4 || v.getUint16(0) !== 0xffd8) return none;
  let p = 2;
  while (p + 4 <= v.byteLength) {
    if (v.getUint8(p) !== 0xff) return none;
    const marker = v.getUint8(p + 1);
    if (marker === 0xda || marker === 0xd9) return none; // image data: no EXIF before it
    const len = v.getUint16(p + 2);
    if (marker === 0xe1 && p + 10 <= v.byteLength && v.getUint32(p + 4) === 0x45786966 && v.getUint16(p + 8) === 0) {
      try { return readTiff(v, p + 10, Math.min(v.byteLength, p + 2 + len)); } catch { return none; }
    }
    p += 2 + len;
  }
  return none;
}

function readTiff(v, t, end) {
  const le = v.getUint16(t) === 0x4949;
  if (!le && v.getUint16(t) !== 0x4d4d) throw new Error('not TIFF');
  const u16 = (o) => v.getUint16(t + o, le), u32 = (o) => v.getUint32(t + o, le);
  if (u16(2) !== 42) throw new Error('not TIFF');
  const size = end - t;
  // One IFD → Map(tag → { type, count, at }) (at: where the value is, from the TIFF start).
  const ifd = (o) => {
    const tags = new Map();
    if (!o || o + 2 > size) return tags;
    const n = u16(o);
    for (let i = 0; i < n && o + 2 + i * 12 + 12 <= size; i++) {
      const e = o + 2 + i * 12;
      const type = u16(e + 2), count = u32(e + 4);
      const bytes = ({ 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 }[type] ?? 1) * count;
      tags.set(u16(e), { type, count, at: bytes <= 4 ? e + 8 : u32(e + 8) });
    }
    return tags;
  };
  const ascii = (e) => {
    if (!e || e.type !== 2 || e.at + e.count > size) return null;
    let s = '';
    for (let i = 0; i < e.count; i++) { const c = v.getUint8(t + e.at + i); if (!c) break; s += String.fromCharCode(c); }
    return s.trim() || null;
  };
  const rationals = (e, n) => {
    if (!e || e.type !== 5 || e.count < n || e.at + n * 8 > size) return null;
    return Array.from({ length: n }, (_, i) => { const d = u32(e.at + i * 8 + 4); return d ? u32(e.at + i * 8) / d : NaN; });
  };
  const ifd0 = ifd(u32(4));
  const exif = ifd(ifd0.get(0x8769) ? u32(ifd0.get(0x8769).at) : 0);
  const gps = ifd(ifd0.get(0x8825) ? u32(ifd0.get(0x8825).at) : 0);

  let takenAt = null;
  const dt = ascii(exif.get(0x9003)) ?? ascii(exif.get(0x9004)) ?? ascii(ifd0.get(0x0132));
  const m = dt && /^(\d{4}):(\d\d):(\d\d)[ T](\d\d):(\d\d):(\d\d)/.exec(dt);
  if (m && m[1] !== '0000') {
    const off = ascii(exif.get(0x9011)) ?? ascii(exif.get(0x9010));
    takenAt = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}${off && /^[+-]\d\d:\d\d$/.test(off) ? off : ''}`;
  }

  let lat = null, lon = null;
  const deg = (r) => (r && r.every(Number.isFinite) ? r[0] + r[1] / 60 + r[2] / 3600 : null);
  const la = deg(rationals(gps.get(2), 3)), lo = deg(rationals(gps.get(4), 3));
  if (la != null && lo != null) {
    const ref = (tag) => { const e = gps.get(tag); return e && e.type === 2 ? String.fromCharCode(v.getUint8(t + e.at)) : ''; };
    lat = ref(1) === 'S' ? -la : la;
    lon = ref(3) === 'W' ? -lo : lo;
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180 || (lat === 0 && lon === 0)) lat = lon = null;
    else { lat = Math.round(lat * 1e6) / 1e6; lon = Math.round(lon * 1e6) / 1e6; }
  }
  return { takenAt, lat, lon };
}

// takenAt → an ISO time for the server. Without an offset the camera's local time is taken as
// the phone's own time zone (the usual case: the photo was taken with this phone).
export function takenIso(takenAt) {
  if (!takenAt) return '';
  const d = new Date(takenAt);
  return Number.isFinite(d.getTime()) ? d.toISOString() : '';
}

// A picked file → the upload fields { taken_at, photo_lat, photo_lon } ('' when unknown). Never throws.
export async function photoFields(file) {
  try {
    const { takenAt, lat, lon } = parseExif(await file.slice(0, HEAD_BYTES).arrayBuffer());
    return { taken_at: takenIso(takenAt), photo_lat: lat ?? '', photo_lon: lon ?? '' };
  } catch {
    return { taken_at: '', photo_lat: '', photo_lon: '' };
  }
}
