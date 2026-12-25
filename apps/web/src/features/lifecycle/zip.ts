/** A ZIP written without compression: files grow chunk by chunk as Blobs, so a large export never sits in memory as one string. */
const TABLE = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
export function crc32(bytes: Uint8Array, crc = 0) {
  let c = ~crc;
  for (const b of bytes) c = TABLE[(c ^ b) & 255]! ^ (c >>> 8);
  return ~c >>> 0;
}

export class Zip {
  private files = new Map<string, { crc: number; size: number; parts: Blob[] }>();
  private enc = new TextEncoder();

  append(name: string, text: string) {
    const f = this.files.get(name) ?? { crc: 0, size: 0, parts: [] };
    const bytes = this.enc.encode(text);
    f.crc = crc32(bytes, f.crc); f.size += bytes.length; f.parts.push(new Blob([bytes]));
    this.files.set(name, f);
  }

  // shortcut: plain ZIP, 4 GB in all (files stay in Storage, only text goes in); ZIP64 beyond that
  blob(): Blob {
    const out: BlobPart[] = [], central: BlobPart[] = [];
    let offset = 0, centralSize = 0;
    for (const [name, f] of this.files) {
      const n = this.enc.encode(name);
      const common = [0x0800, 0, 0, 0x21]; // UTF-8 names, stored, 1980-01-01
      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true);
      common.forEach((v, i) => local.setUint16(6 + i * 2, v, true));
      const dir = new DataView(new ArrayBuffer(46));
      dir.setUint32(0, 0x02014b50, true); dir.setUint16(4, 20, true); dir.setUint16(6, 20, true);
      common.forEach((v, i) => dir.setUint16(8 + i * 2, v, true));
      for (const [d, at] of [[local, 14], [dir, 16]] as const) {
        d.setUint32(at, f.crc, true); d.setUint32(at + 4, f.size, true); d.setUint32(at + 8, f.size, true); d.setUint16(at + 12, n.length, true);
      }
      dir.setUint32(42, offset, true);
      out.push(local.buffer, n, ...f.parts);
      central.push(dir.buffer, n);
      offset += 30 + n.length + f.size; centralSize += 46 + n.length;
    }
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, this.files.size, true); end.setUint16(10, this.files.size, true);
    end.setUint32(12, centralSize, true); end.setUint32(16, offset, true);
    return new Blob([...out, ...central, end.buffer], { type: "application/zip" });
  }
}

export function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  Object.assign(document.createElement("a"), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
