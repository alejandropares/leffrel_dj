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
