import { ensureDefaultKit } from './drums/kit';
import { ProjectGraph } from './graph';
import { beatsToSeconds, collectEvents, projectEnd, type Beat, type Project } from './model';

export interface RenderOptions {
  from?: Beat;
  to?: Beat;
  /** Render only these tracks (bounce); the others are muted. Returns still apply. */
  trackIds?: string[];
  /** Include the reverb / delay returns (off for a dry bounce). */
  returns?: boolean;
  sampleRate?: number;
  /** Seconds of release / reverb tail after `to`. */
  tail?: number;
  /** Master safety limiter (default on; off for stems / bounces that will be mixed again). */
  limiter?: boolean;
}

/**
 * Renders the project faster than realtime with an OfflineAudioContext,
 * using exactly the same graph (instruments, strips, returns) as playback.
 */
export async function renderProject(project: Project, options: RenderOptions = {}): Promise<AudioBuffer> {
  const sampleRate = options.sampleRate ?? 48000;
  await ensureDefaultKit(sampleRate);
  const from = options.from ?? 0;
  const to = options.to ?? Math.max(project.beatsPerBar, projectEnd(project));
  const tail = options.tail ?? 2.5;
  const seconds = beatsToSeconds(to - from, project.bpm) + tail;
  const ctx = new OfflineAudioContext(2, Math.max(1, Math.ceil(seconds * sampleRate)), sampleRate);

  let rendered = project;
  if (options.trackIds) {
    const keep = new Set(options.trackIds);
    rendered = {
      ...project,
      tracks: project.tracks.map((t) => ({ ...t, mixer: { ...t.mixer, muted: !keep.has(t.id), soloed: false } })),
    };
  }
  if (options.returns === false) rendered = { ...rendered, returns: { reverb: { ...rendered.returns.reverb, levelDb: -Infinity }, delay: { ...rendered.returns.delay, levelDb: -Infinity } } };

  // Same brick-wall safety limiter as the live master, so the export sounds like playback and never clips.
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -0.5;
  limiter.knee.value = 0;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.001;
  limiter.release.value = 0.08;
  limiter.connect(ctx.destination);
  const graph = new ProjectGraph(ctx, options.limiter === false ? ctx.destination : limiter);
  graph.sync(rendered);
  const spb = 60 / project.bpm;
  for (const event of collectEvents(rendered, from, to, { ongoing: true, until: to })) {
    if (event.type === 'audio') graph.schedule(event, (event.at - from) * spb);
    else graph.schedule(event, (event.on - from) * spb, (event.off - from) * spb);
  }
  const buffer = await ctx.startRendering();
  if (options.limiter !== false) {
    // The compressor can let the first millisecond of a transient through: offline we can
    // simply pull the whole render down to the ceiling if anything still peaks above it.
    const ceiling = Math.pow(10, -0.3 / 20);
    const peak = Math.pow(10, peakDb(buffer) / 20);
    if (peak > ceiling) {
      const gain = ceiling / peak;
      for (let c = 0; c < buffer.numberOfChannels; c++) {
        const data = buffer.getChannelData(c);
        for (let i = 0; i < data.length; i++) data[i]! *= gain;
      }
    }
  }
  return buffer;
}

/** Peak level of a rendered buffer in dBFS (for the export summary and tests). */
export function peakDb(buffer: AudioBuffer): number {
  let peak = 0;
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < data.length; i++) peak = Math.max(peak, Math.abs(data[i]!));
  }
  return peak > 0 ? 20 * Math.log10(peak) : -Infinity;
}
