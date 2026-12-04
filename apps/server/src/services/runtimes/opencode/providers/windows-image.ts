/** Supported Windows executable architectures. */
export const PE_MACHINE = { x64: 0x8664, arm64: 0xaa64 } as const;
const PE_OPTIONAL_HEADER_OFFSET = 24; // Four-byte signature and 20-byte COFF header.
const PE32_PLUS_FIXED_OPTIONAL_SIZE = 112;
const PE_SECTION_HEADER_SIZE = 40;

/** Check the architecture and full header bounds without loading a large managed image. */
export function matchesWindowsImage(
  machine: number,
  size: number,
  read: (into: Buffer, offset: number) => number,
  consoleOnly = false
): boolean {
  const headers = Buffer.alloc(64);
  if (read(headers, 0) !== headers.length) return false;
  if (headers.toString('ascii', 0, 2) !== 'MZ') return false;
  const offset = headers.readUInt32LE(0x3c);
  const pe = Buffer.alloc(PE_OPTIONAL_HEADER_OFFSET + (consoleOnly ? 70 : 2));
  if (offset < headers.length || offset > size - pe.length) return false;
  if (read(pe, offset) !== pe.length) return false;
  const sections = pe.readUInt16LE(6);
  const optionalSize = pe.readUInt16LE(20);
  const flags = pe.readUInt16LE(22);
  const headersEnd =
    offset + PE_OPTIONAL_HEADER_OFFSET + optionalSize + sections * PE_SECTION_HEADER_SIZE;
  return (
    pe.readUInt32LE(0) === 0x00004550 &&
    pe.readUInt16LE(4) === machine &&
    optionalSize >= PE32_PLUS_FIXED_OPTIONAL_SIZE &&
    sections > 0 &&
    headersEnd <= size &&
    (!consoleOnly || pe.readUInt16LE(PE_OPTIONAL_HEADER_OFFSET + 68) === 3) &&
    (flags & 0x0002) !== 0 && // Executable image.
    (flags & 0x2000) === 0 && // The image is not a DLL.
    pe.readUInt16LE(PE_OPTIONAL_HEADER_OFFSET) === 0x020b // A 64-bit optional header.
  );
}
