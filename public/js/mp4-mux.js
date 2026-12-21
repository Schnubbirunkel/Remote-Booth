// Kleiner Schreiber für fragmentiertes MP4 (eine H.264-Videospur).
// Jedes Fragment (moof + mdat) wird einfach an die Datei angehängt. Bricht die Aufnahme ab,
// bleibt alles bis zum letzten Fragment abspielbar – passend zu den Upload-Häppchen.
export const TIMESCALE = 90000;

const enc = new TextEncoder();
const u8 = (...v) => Uint8Array.from(v);
const u16 = v => u8((v >>> 8) & 255, v & 255);
const u32 = v => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v >>> 0); return b; };
const i32 = v => { const b = new Uint8Array(4); new DataView(b.buffer).setInt32(0, v); return b; };
const u64 = v => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(Math.round(v))); return b; };
const zeros = n => new Uint8Array(n);
const str = s => enc.encode(s);
function concat(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.byteLength; }
  return out;
}
function box(type, ...parts) {
  const body = concat(parts);
  return concat([u32(body.byteLength + 8), str(type), body]);
}
const full = (type, version, flags, ...parts) => box(type, u32((version << 24) | flags), ...parts);
const MATRIX = concat([u32(0x10000), zeros(12), u32(0x10000), zeros(12), u32(0x40000000)]);

// avcC = decoderConfig.description von WebCodecs (Format „avc“)
export function initSegment({ width, height, avcC }) {
  const avc1 = box('avc1', zeros(6), u16(1), zeros(16), u16(width), u16(height), u32(0x480000), u32(0x480000),
    zeros(4), u16(1), zeros(32), u16(24), u16(0xffff), box('avcC', new Uint8Array(avcC)));
  const stbl = box('stbl', full('stsd', 0, 0, u32(1), avc1),
    full('stts', 0, 0, u32(0)), full('stsc', 0, 0, u32(0)), full('stsz', 0, 0, u32(0), u32(0)), full('stco', 0, 0, u32(0)));
  const minf = box('minf', full('vmhd', 0, 1, zeros(8)), box('dinf', full('dref', 0, 0, u32(1), full('url ', 0, 1))), stbl);
  const mdia = box('mdia', full('mdhd', 0, 0, zeros(8), u32(TIMESCALE), u32(0), u16(0x55c4), u16(0)),
    full('hdlr', 0, 0, u32(0), str('vide'), zeros(12), str('Remote Booth\0')), minf);
  const tkhd = full('tkhd', 0, 3, zeros(8), u32(1), u32(0), u32(0), zeros(8), zeros(8), MATRIX, u32(width << 16), u32(height << 16));
  const mvhd = full('mvhd', 0, 0, zeros(8), u32(TIMESCALE), u32(0), u32(0x10000), u16(0x100), zeros(10), MATRIX, zeros(24), u32(2));
  return concat([
    box('ftyp', str('iso6'), u32(1), str('iso6'), str('avc1'), str('mp41')),
    box('moov', mvhd, box('trak', tkhd, mdia), box('mvex', full('trex', 0, 0, u32(1), u32(1), u32(0), u32(0), u32(0)))),
  ]);
}

// samples: [{ data: Uint8Array, dts, pts, duration, key }] – Zeiten in TIMESCALE-Einheiten
export function fragment(seq, samples) {
  const entries = samples.map(s => concat([u32(s.duration), u32(s.data.byteLength), u32(s.key ? 0x02000000 : 0x01010000), i32(s.pts - s.dts)]));
  const moof = dataOffset => box('moof', full('mfhd', 0, 0, u32(seq)),
    box('traf', full('tfhd', 0, 0x020000, u32(1)), full('tfdt', 1, 0, u64(samples[0].dts)),
      full('trun', 1, 0x000f01, u32(samples.length), i32(dataOffset), ...entries)));
  const head = moof(moof(0).byteLength + 8);
  const size = samples.reduce((n, s) => n + s.data.byteLength, 0);
  return concat([head, u32(size + 8), str('mdat'), ...samples.map(s => s.data)]);
}
