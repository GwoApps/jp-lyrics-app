import { MAX_AUDIO_BYTES } from './model.ts';

const ascii = new TextDecoder('latin1');

function pcmWave(data: Uint8Array, size: number) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let pcm = false;
  for (let pos = 12; pos + 8 <= data.length;) {
    const tag = ascii.decode(data.subarray(pos, pos + 4));
    const length = view.getUint32(pos + 4, true);
    pos += 8;
    if (pos + length > size) return false;
    if (tag === 'fmt ' && length >= 16 && pos + 16 <= data.length) {
      const format = view.getUint16(pos, true);
      const extensible = format === 0xfffe && length >= 40 && pos + 40 <= data.length && view.getUint16(pos + 24, true) === 1;
      pcm = (format === 1 || extensible) && view.getUint16(pos + 2, true) > 0
        && view.getUint32(pos + 4, true) > 0 && view.getUint16(pos + 14, true) > 0;
    }
    if (tag === 'data') return pcm && length > 0;
    pos += length + (length % 2);
  }
  return false;
}

/** Walk top-level MP4 boxes. The audio sample description can be after mdat,
 * so checking the ftyp brand alone would accept a renamed video or empty file. */
async function aacAudio(audio: Blob) {
  let hasMedia = false, hasAudio = false;
  for (let pos = 0, i = 0; pos + 8 <= audio.size && i < 128; i++) {
    const header = await audio.slice(pos, pos + 16).arrayBuffer();
    const view = new DataView(header);
    const tag = ascii.decode(header.slice(4, 8));
    let length = view.getUint32(0);
    if (length === 1 && header.byteLength >= 16) length = Number(view.getBigUint64(8));
    if (length === 0) length = audio.size - pos;
    if (length < 8 || length > audio.size - pos) return false;
    if (tag === 'mdat' && length > 8) hasMedia = true;
    if (tag === 'moov') {
      const description = ascii.decode(await audio.slice(pos, pos + Math.min(length, 4 * 1024 * 1024)).arrayBuffer());
      hasAudio = description.includes('soun') && description.includes('mp4a') && !description.includes('vide');
    }
    pos += length;
  }
  return hasMedia && hasAudio;
}

/** Cheap structural checks before atomically replacing a known-good track.
 * The browser also has to decode the preview before enabling upload. */
async function audioMime(audio: Blob) {
  const header = new Uint8Array(await audio.slice(0, 16).arrayBuffer());
  const tag = ascii.decode(header);
  if (tag.startsWith('RIFF') && tag.startsWith('WAVE', 8)) {
    const data = new Uint8Array(await audio.slice(0, 1024 * 1024).arrayBuffer());
    return pcmWave(data, audio.size) ? 'audio/wav' : null;
  }
  if (tag.startsWith('ftyp', 4)) return await aacAudio(audio) ? 'audio/mp4' : null;
  // Skip the optional ID3v2 tag, which can contain a large album cover.
  let pos = 0;
  if (tag.startsWith('ID3')) {
    if (header.subarray(6, 10).some(n => n > 127)) return null;
    pos = 10 + header.subarray(6, 10).reduce((n, b) => n * 128 + b, 0);
    if (header[3] === 4 && header[5] & 0x10) pos += 10;
  }
  const [sync, version, params] = new Uint8Array(await audio.slice(pos, pos + 4).arrayBuffer());
  return pos + 24 < audio.size && sync === 0xff && (version & 0xe6) === 0xe2 && (version & 0x18) !== 8
    && (params >> 4) > 0 && (params >> 4) < 15 && (params & 12) !== 12 ? 'audio/mpeg' : null;
}

export async function readUpload(request: Request): Promise<Blob | null> {
  const length = Number(request.headers.get('content-length'));
  if (!request.body || length > MAX_AUDIO_BYTES) return null;
  const reader = request.body.getReader();
  const parts: BlobPart[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_AUDIO_BYTES) {
      await reader.cancel();
      return null;
    }
    parts.push(value as Uint8Array<ArrayBuffer>);
  }
  if (size < 44 || (length && length !== size)) return null;
  const bytes = new Blob(parts);
  const type = await audioMime(bytes);
  return type ? bytes.slice(0, size, type) : null;
}

export function requestedBytes(range: string | null, size: number) {
  if (!range) return { start: 0, end: size - 1 };
  const match = /^bytes=(\d*)-(\d*)$/i.exec(range.trim());
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(size - Number(match[2]), 0);
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  return start <= end ? { start, end } : null;
}
