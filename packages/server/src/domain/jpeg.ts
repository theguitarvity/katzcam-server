// Cuts a stream of JPEG pictures at their end markers. Inside the compressed data
// a 0xFF is always followed by 0x00 or a restart marker, so 0xFFD9 is the end.
import type { Picture } from './h264.ts';

export function splitJpegs(bytes: Uint8Array): { pictures: Picture[]; rest: Uint8Array } {
  const pictures: Picture[] = [];
  let start = 0;
  for (let i = 1; i < bytes.length; i++) {
    if (bytes[i - 1] !== 0xff || bytes[i] !== 0xd9) continue;
    pictures.push({ data: bytes.subarray(start, i + 1), key: true });
    start = i + 1;
  }
  return { pictures, rest: bytes.subarray(start) };
}
