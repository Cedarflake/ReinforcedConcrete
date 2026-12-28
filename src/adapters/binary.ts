export const mib = 1024 * 1024
export const join = (...parts: Uint8Array[]) => Buffer.concat(parts)
export class UnknownLayout extends Error {}
export function ensure(value: unknown, message: string): asserts value {
  if (!value) throw new UnknownLayout(message)
}

export function span(bytes: Buffer, offset: number, length: number) {
  ensure(Number.isSafeInteger(offset) && Number.isSafeInteger(length) &&
    offset >= 0 && length >= 0 && offset + length <= bytes.length, "工程记录长度不匹配")
  return bytes.subarray(offset, offset + length)
}

export const word = (b: Buffer, p: number) => span(b, p, 2).readUInt16LE()
