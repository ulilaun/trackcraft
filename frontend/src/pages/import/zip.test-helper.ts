// Testhilfe: kleines ZIP im Speicher bauen (Strava-Export, Issue #98).
import { deflateRawSync } from "node:zlib";

/** Minimales ZIP (ohne Prüfsummen, die der Leser nicht prüft); `deflate` packt die Einträge. */
export function zip(files: Record<string, Uint8Array | string>, deflate = true): Uint8Array<ArrayBuffer> {
  const enc = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = typeof content === "string" ? enc.encode(content) : content;
    const packed = deflate ? new Uint8Array(deflateRawSync(data)) : data;
    const n = enc.encode(name);
    const local = new DataView(new ArrayBuffer(30 + n.length));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(8, deflate ? 8 : 0, true);
    local.setUint32(18, packed.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, n.length, true);
    new Uint8Array(local.buffer).set(n, 30);
    const central = new DataView(new ArrayBuffer(46 + n.length));
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(10, deflate ? 8 : 0, true);
    central.setUint32(20, packed.length, true);
    central.setUint32(24, data.length, true);
    central.setUint16(28, n.length, true);
    central.setUint32(42, offset, true);
    new Uint8Array(central.buffer).set(n, 46);
    locals.push(new Uint8Array(local.buffer), packed);
    centrals.push(new Uint8Array(central.buffer));
    offset += local.byteLength + packed.length;
  }
  const cdSize = centrals.reduce((s, c) => s + c.length, 0);
  const eocd = new DataView(new ArrayBuffer(22));
  eocd.setUint32(0, 0x06054b50, true);
  eocd.setUint16(8, centrals.length, true);
  eocd.setUint16(10, centrals.length, true);
  eocd.setUint32(12, cdSize, true);
  eocd.setUint32(16, offset, true);
  const parts = [...locals, ...centrals, new Uint8Array(eocd.buffer)];
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
