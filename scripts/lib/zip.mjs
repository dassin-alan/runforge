import { deflateRawSync, crc32 } from "node:zlib";
import { readFileSync, statSync } from "node:fs";

const LOCAL_HEADER = 0x04034b50;
const CENTRAL_HEADER = 0x02014b50;
const EOCD = 0x06054b50;

function u16(value) {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(value & 0xffff, 0);
  return b;
}

function u32(value) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(value >>> 0, 0);
  return b;
}

/**
 * Minimal deterministic ZIP writer. Entries always use "/" separators
 * regardless of platform. Files are deflated.
 */
export function createZip(files) {
  // files: Array<{ path: string (relative, "/" separators), content: Buffer }>
  const central = [];
  const chunks = [];
  let offset = 0;

  const sorted = [...files].sort((a, b) => a.path.localeCompare(b.path));

  for (const file of sorted) {
    const nameBuffer = Buffer.from(file.path, "utf8");
    const data = file.content;
    const deflated = deflateRawSync(data);
    const crc = crc32(data);
    const method = 8; // deflate
    const dosTime = 0;
    const dosDate = 0x0021; // 1980-01-01
    const crcBuf = u32(crc);

    const localHeader = Buffer.concat([
      u32(LOCAL_HEADER),
      u16(20), // version needed
      u16(0x0800), // flags (UTF-8)
      u16(method),
      u16(dosTime),
      u16(dosDate),
      crcBuf,
      u32(deflated.length),
      u32(data.length),
      u16(nameBuffer.length),
      u16(0), // extra len
    ]);
    const localEntry = Buffer.concat([localHeader, nameBuffer, deflated]);
    chunks.push(localEntry);

    const centralHeader = Buffer.concat([
      u32(CENTRAL_HEADER),
      u16(20), // version made by
      u16(20), // version needed
      u16(0x0800),
      u16(method),
      u16(dosTime),
      u16(dosDate),
      crcBuf,
      u32(deflated.length),
      u32(data.length),
      u16(nameBuffer.length),
      u16(0),
      u16(0),
      u16(0),
      u16(0),
      u32(0),
      u32(offset),
    ]);
    central.push(Buffer.concat([centralHeader, nameBuffer]));
    offset += localEntry.length;
  }

  const centralDirectory = Buffer.concat(central);
  const centralOffset = offset;
  const totalEntries = sorted.length;

  const eocd = Buffer.concat([
    u32(EOCD),
    u16(0),
    u16(0),
    u16(totalEntries),
    u16(totalEntries),
    u32(centralDirectory.length),
    u32(centralOffset),
    u16(0),
  ]);

  return Buffer.concat([...chunks, centralDirectory, eocd]);
}

/**
 * List the entries (paths) of a ZIP buffer using the central directory.
 * Returns entries with their uncompressed size.
 */
export function listZip(buffer) {
  const entries = [];
  let pos = buffer.length - 22;
  while (pos > 0 && buffer.readUInt32LE(pos) !== EOCD) pos--;
  if (buffer.readUInt32LE(pos) !== EOCD) throw new Error("invalid zip: no EOCD");
  const count = buffer.readUInt16LE(pos + 10);
  let cd = buffer.readUInt32LE(pos + 16);
  for (let i = 0; i < count; i++) {
    if (buffer.readUInt32LE(cd) !== CENTRAL_HEADER) throw new Error("invalid central header");
    const nameLen = buffer.readUInt16LE(cd + 28);
    const size = buffer.readUInt32LE(cd + 24);
    const name = buffer.subarray(cd + 46, cd + 46 + nameLen).toString("utf8");
    entries.push({ name, size });
    cd += 46 + nameLen;
  }
  return entries;
}

export function fileBuffer(path) {
  return readFileSync(path);
}

export function fileExists(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}
