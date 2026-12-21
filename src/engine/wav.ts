/** WAV (RIFF) encoder for stem / bounce exports. */

export type WavBitDepth = 16 | 24 | 32;

/**
 * Encodes planar channel data as a WAV file. 16/24-bit are PCM integer,
 * 32-bit is IEEE float (lossless for anything the engine renders).
 */
export function encodeWav(channels: Float32Array[], sampleRate: number, bitDepth: WavBitDepth = 24): ArrayBuffer {
  const numChannels = channels.length;
  const length = channels[0]?.length ?? 0;
  const bytesPerSample = bitDepth / 8;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = length * blockAlign;
  const isFloat = bitDepth === 32;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeString = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  writeString(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, isFloat ? 3 : 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);
  writeString(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < length; i++) {
    for (let c = 0; c < numChannels; c++) {
      const sample = channels[c]![i]!;
      if (isFloat) {
        view.setFloat32(offset, sample, true);
      } else {
        const clamped = Math.max(-1, Math.min(1, sample));
        if (bitDepth === 16) {
          view.setInt16(offset, Math.round(clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff), true);
        } else {
          const v = Math.round(clamped < 0 ? clamped * 0x800000 : clamped * 0x7fffff);
          view.setUint8(offset, v & 0xff);
          view.setUint8(offset + 1, (v >> 8) & 0xff);
          view.setUint8(offset + 2, (v >> 16) & 0xff);
        }
      }
      offset += bytesPerSample;
    }
  }
  return buffer;
}

export function encodeAudioBuffer(buffer: AudioBuffer, bitDepth: WavBitDepth = 24): ArrayBuffer {
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
  return encodeWav(channels, buffer.sampleRate, bitDepth);
}

export interface DecodedWav {
  sampleRate: number;
  channels: Float32Array<ArrayBuffer>[];
}

/**
 * WAV (RIFF) decoder for project assets: PCM 8/16/24/32-bit integer and
 * 32/64-bit IEEE float, including WAVE_FORMAT_EXTENSIBLE. Decoding ourselves
 * keeps the file's own sample rate and exact sample values (decodeAudioData
 * would resample to the context rate).
 */
export function decodeWav(data: ArrayBuffer): DecodedWav {
  const view = new DataView(data);
  const text = (offset: number) => String.fromCharCode(view.getUint8(offset), view.getUint8(offset + 1), view.getUint8(offset + 2), view.getUint8(offset + 3));
  if (data.byteLength < 12 || text(0) !== 'RIFF' || text(8) !== 'WAVE') throw new Error('Not a WAV file');
  let offset = 12;
  let format = 0;
  let numChannels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataOffset = -1;
  let dataSize = 0;
  while (offset + 8 <= data.byteLength) {
    const id = text(offset);
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (id === 'fmt ') {
      format = view.getUint16(body, true);
      numChannels = view.getUint16(body + 2, true);
      sampleRate = view.getUint32(body + 4, true);
      bitsPerSample = view.getUint16(body + 14, true);
      // WAVE_FORMAT_EXTENSIBLE: the real format is the first 2 bytes of the sub-format GUID.
      if (format === 0xfffe && size >= 26) format = view.getUint16(body + 24, true);
    } else if (id === 'data') {
      dataOffset = body;
      dataSize = Math.min(size, data.byteLength - body);
      break;
    }
    offset = body + size + (size % 2);
  }
  if (!numChannels || !sampleRate || dataOffset < 0) throw new Error('Malformed WAV file');
  const isFloat = format === 3;
  if (!isFloat && format !== 1) throw new Error(`Unsupported WAV encoding (format ${format})`);
  const bytes = bitsPerSample / 8;
  const frame = bytes * numChannels;
  const length = Math.floor(dataSize / frame);
  const channels = Array.from({ length: numChannels }, () => new Float32Array(length));
  for (let i = 0; i < length; i++) {
    for (let c = 0; c < numChannels; c++) {
      const p = dataOffset + i * frame + c * bytes;
      let v: number;
      if (isFloat) v = bitsPerSample === 64 ? view.getFloat64(p, true) : view.getFloat32(p, true);
      else if (bitsPerSample === 16) v = view.getInt16(p, true) / 32768;
      else if (bitsPerSample === 24) {
        const raw = view.getUint8(p) | (view.getUint8(p + 1) << 8) | (view.getInt8(p + 2) << 16);
        v = raw / 8388608;
      } else if (bitsPerSample === 32) v = view.getInt32(p, true) / 2147483648;
      else if (bitsPerSample === 8) v = (view.getUint8(p) - 128) / 128;
      else throw new Error(`Unsupported WAV bit depth ${bitsPerSample}`);
      channels[c]![i] = v;
    }
  }
  return { sampleRate, channels };
}
