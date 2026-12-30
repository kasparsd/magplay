// Bencode (BEP 3). A value stays a validated span of the input and is read on demand, so a message full of tiny
// items allocates nothing until something asks for them.

/** The encoded bytes of one well formed value. */
export type Value = Buffer

export type Encodable = number | string | Uint8Array | Encodable[] | { [key: string]: Encodable }

/** Deeper input is rejected, which also bounds the recursion. */
const MAX_DEPTH = 32

const COLON = 0x3a
const MINUS = 0x2d
const ZERO = 0x30
const DICT = 0x64
const END = 0x65
const INT = 0x69
const LIST = 0x6c

/** The canonical decimal at data[from, to), or -1. Anything that a number can't hold exactly is refused, not rounded. */
function natural (data: Buffer, from: number, to: number): number {
  if (from >= to || (to - from > 1 && data[from] === ZERO)) return -1
  let n = 0
  for (let i = from; i < to; i++) {
    const digit = data[i]! - ZERO
    if (digit < 0 || digit > 9) return -1
    n = n * 10 + digit
    if (n > Number.MAX_SAFE_INTEGER) return -1
  }
  return n
}

/** Where the string at `at` ends, or -1. */
function stringEnd (data: Buffer, at: number): number {
  let colon = at
  while (colon < at + 20 && colon < data.length && data[colon] !== COLON) colon++
  if (data[colon] !== COLON) return -1
  const length = natural(data, at, colon)
  const end = colon + 1 + length
  return length < 0 || end > data.length ? -1 : end
}

function integer (data: Buffer, from: number, to: number): number | undefined {
  const negative = data[from] === MINUS
  const n = natural(data, negative ? from + 1 : from, to)
  if (n < 0 || (negative && n === 0)) return
  return negative ? -n : n
}

/** Where the value at `at` ends, or -1 when it is malformed. */
function valueEnd (data: Buffer, at: number, depth: number): number {
  const kind = data[at]
  if (kind === INT) {
    let end = at + 1
    while (end < at + 22 && end < data.length && data[end] !== END) end++
    return data[end] === END && integer(data, at + 1, end) !== undefined ? end + 1 : -1
  }
  if ((kind === LIST || kind === DICT) && depth < MAX_DEPTH) {
    let next = at + 1
    while (next < data.length && data[next] !== END) {
      if (kind === DICT) next = stringEnd(data, next)
      if (next < 0) return -1
      next = valueEnd(data, next, depth + 1)
      if (next < 0) return -1
    }
    return next < data.length ? next + 1 : -1
  }
  return stringEnd(data, at)
}

/** The value at the start of `data` and the bytes that follow it. */
export function split (data: Buffer): [Value, Buffer] | undefined {
  const end = valueEnd(data, 0, 0)
  if (end >= 0) return [data.subarray(0, end), data.subarray(end)]
}

/** Reads `data` as exactly one value. */
export function parse (data: Buffer): Value | undefined {
  if (valueEnd(data, 0, 0) === data.length) return data
}

export function int (value: Value | undefined): number | undefined {
  if (value?.[0] === INT) return integer(value, 1, value.length - 1)
}

export function bytes (value: Value | undefined): Buffer | undefined {
  if (value && value[0]! >= ZERO && value[0]! <= ZERO + 9) return value.subarray(value.indexOf(COLON) + 1)
}

export function list (value: Value | undefined): Generator<Value> | undefined {
  if (value?.[0] === LIST) return items(value)
}

function * items (value: Value): Generator<Value> {
  for (let at = 1; value[at] !== END;) {
    const end = valueEnd(value, at, 0)
    yield value.subarray(at, end)
    at = end
  }
}

export function * entries (value: Value): Generator<[Buffer, Value]> {
  if (value[0] !== DICT) return
  for (let at = 1; value[at] !== END;) {
    const keyEnd = stringEnd(value, at)
    const end = valueEnd(value, keyEnd, 0)
    yield [bytes(value.subarray(at, keyEnd))!, value.subarray(keyEnd, end)]
    at = end
  }
}

/** The value of an ASCII `key`. Compares in place: every message is read by key, and most of its fields are skipped. */
export function get (value: Value | undefined, key: string): Value | undefined {
  if (value?.[0] !== DICT) return
  for (let at = 1; value[at] !== END;) {
    const from = stringEnd(value, at)
    const end = valueEnd(value, from, 0)
    if (isString(value, at, from, key)) return value.subarray(from, end)
    at = end
  }
}

/** Whether the encoded string at data[at, end) is `text`. */
function isString (data: Buffer, at: number, end: number, text: string): boolean {
  const start = end - text.length
  if (data[start - 1] !== COLON || natural(data, at, start - 1) !== text.length) return false
  for (let i = 0; i < text.length; i++) {
    if (data[start + i] !== text.charCodeAt(i)) return false
  }
  return true
}

export function encode (value: Encodable): Buffer {
  const parts: Uint8Array[] = []
  write(value, parts)
  return Buffer.concat(parts)
}

function write (value: Encodable, parts: Uint8Array[]): void {
  if (typeof value === 'number') {
    parts.push(Buffer.from(`i${value}e`))
  } else if (typeof value === 'string' || value instanceof Uint8Array) {
    const data = typeof value === 'string' ? Buffer.from(value) : value
    parts.push(Buffer.from(`${data.length}:`), data)
  } else if (Array.isArray(value)) {
    parts.push(Buffer.from('l'))
    for (const item of value) write(item, parts)
    parts.push(Buffer.from('e'))
  } else {
    parts.push(Buffer.from('d'))
    // BEP 3: keys are in byte order.
    for (const key of Object.keys(value).sort()) {
      write(key, parts)
      write(value[key]!, parts)
    }
    parts.push(Buffer.from('e'))
  }
}
