/**
 * Drum kit model + the sample bank. Kit configs are plain data (they live in
 * the project and in undo history); the audio lives in the bank, keyed by id.
 * The default kit is synthesized on first use, so the drum machine works
 * without any sample files.
 */

export const PAD_COUNT = 16;
/** Pad i plays on MIDI note 36 + i (C1 upwards, like most pad controllers). */
export const PAD_BASE_NOTE = 36;

export interface PadConfig {
  name: string;
  sampleId: string | null;
  /** dB */
  gainDb: number;
  /** −1..1 */
  pan: number;
  /** Semitones, −24..+24 */
  pitch: number;
  /** Amplitude decay in seconds; ≥ 4 plays the whole sample. */
  decay: number;
  /** Low-pass cutoff in Hz (20000 = open). */
  cutoff: number;
  reverse: boolean;
  /** 0 = none; pads in the same group cut each other off (open / closed hi-hat). */
  choke: number;
  muted: boolean;
}

export interface DrumKitConfig {
  name: string;
  pads: PadConfig[];
}

export const FULL_DECAY = 4;

export const defaultPad = (name: string, sampleId: string | null, patch: Partial<PadConfig> = {}): PadConfig => ({
  name,
  sampleId,
  gainDb: 0,
  pan: 0,
  pitch: 0,
  decay: FULL_DECAY,
  cutoff: 20000,
  reverse: false,
  choke: 0,
  muted: false,
  ...patch,
});

type Recipe = { id: string; name: string; seconds: number; build: (ctx: OfflineAudioContext) => void; pad?: Partial<PadConfig> };

// ---------------------------------------------------------------- synthesis helpers
const noise = (ctx: OfflineAudioContext, seconds: number) => {
  const buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * seconds), ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  return src;
};
const env = (ctx: OfflineAudioContext, peak: number, decay: number, attack = 0.0015) => {
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, 0);
  g.gain.linearRampToValueAtTime(peak, attack);
  g.gain.setTargetAtTime(0, attack, decay);
  return g;
};
const filter = (ctx: OfflineAudioContext, type: BiquadFilterType, freq: number, q = 0.7) => {
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = q;
  return f;
};
/** Kick / tom: sine with a falling pitch envelope. */
const drum = (ctx: OfflineAudioContext, from: number, to: number, sweep: number, decay: number, level = 1) => {
  const osc = ctx.createOscillator();
  osc.frequency.setValueAtTime(from, 0);
  osc.frequency.exponentialRampToValueAtTime(to, sweep);
  osc.connect(env(ctx, level, decay)).connect(ctx.destination);
  osc.start(0);
};
/** 808-style metallic source: six detuned squares. */
const metal = (ctx: OfflineAudioContext, base: number, decay: number, hp: number, level = 0.25) => {
  const ratios = [2, 3, 4.16, 5.43, 6.79, 8.21];
  const out = env(ctx, level, decay);
  const hpf = filter(ctx, 'highpass', hp, 0.9);
  const bpf = filter(ctx, 'bandpass', hp * 1.4, 0.6);
  for (const r of ratios) {
    const osc = ctx.createOscillator();
    osc.type = 'square';
    osc.frequency.value = base * r;
    osc.connect(hpf);
    osc.start(0);
  }
  hpf.connect(bpf).connect(out).connect(ctx.destination);
};
const noiseHit = (ctx: OfflineAudioContext, seconds: number, type: BiquadFilterType, freq: number, decay: number, level: number, q = 0.7, at = 0) => {
  const src = noise(ctx, seconds);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, 0);
  g.gain.setValueAtTime(0, at);
  g.gain.linearRampToValueAtTime(level, at + 0.001);
  g.gain.setTargetAtTime(0, at + 0.001, decay);
  src.connect(filter(ctx, type, freq, q)).connect(g).connect(ctx.destination);
  src.start(0);
};

const RECIPES: Recipe[] = [
  {
    id: 'kit:kick', name: 'Kick', seconds: 0.9,
    build: (ctx) => {
      drum(ctx, 160, 44, 0.09, 0.22, 1);
      noiseHit(ctx, 0.02, 'highpass', 3000, 0.003, 0.35);
    },
  },
  {
    id: 'kit:snare', name: 'Snare', seconds: 0.6,
    build: (ctx) => {
      drum(ctx, 240, 175, 0.03, 0.06, 0.55);
      noiseHit(ctx, 0.6, 'highpass', 1500, 0.07, 0.7);
      noiseHit(ctx, 0.6, 'bandpass', 4500, 0.05, 0.35, 0.8);
    },
  },
  {
    id: 'kit:clap', name: 'Clap', seconds: 0.7,
    build: (ctx) => {
      for (const at of [0, 0.011, 0.023]) noiseHit(ctx, 0.7, 'bandpass', 1200, 0.006, 0.8, 1.6, at);
      noiseHit(ctx, 0.7, 'bandpass', 1300, 0.12, 0.55, 1.2, 0.034);
    },
  },
  { id: 'kit:chh', name: 'Closed Hat', seconds: 0.25, build: (ctx) => metal(ctx, 205, 0.022, 7000), pad: { choke: 1 } },
  { id: 'kit:ohh', name: 'Open Hat', seconds: 1, build: (ctx) => metal(ctx, 205, 0.22, 6800), pad: { choke: 1 } },
  { id: 'kit:tom-lo', name: 'Low Tom', seconds: 0.9, build: (ctx) => drum(ctx, 140, 82, 0.12, 0.2, 0.9) },
  { id: 'kit:tom-mid', name: 'Mid Tom', seconds: 0.8, build: (ctx) => drum(ctx, 200, 120, 0.11, 0.17, 0.9) },
  { id: 'kit:tom-hi', name: 'Hi Tom', seconds: 0.7, build: (ctx) => drum(ctx, 290, 175, 0.1, 0.14, 0.9) },
  {
    id: 'kit:rim', name: 'Rim', seconds: 0.2,
    build: (ctx) => {
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.value = 1700;
      osc.connect(filter(ctx, 'highpass', 900)).connect(env(ctx, 0.9, 0.012)).connect(ctx.destination);
      osc.start(0);
      noiseHit(ctx, 0.05, 'bandpass', 3500, 0.004, 0.5, 2);
    },
  },
  {
    id: 'kit:cowbell', name: 'Cowbell', seconds: 0.6,
    build: (ctx) => {
      const out = env(ctx, 0.35, 0.09);
      const bp = filter(ctx, 'bandpass', 900, 1.4);
      for (const f of [540, 800]) {
        const osc = ctx.createOscillator();
        osc.type = 'square';
        osc.frequency.value = f;
        osc.connect(bp);
        osc.start(0);
      }
      bp.connect(out).connect(ctx.destination);
    },
  },
  {
    id: 'kit:crash', name: 'Crash', seconds: 2.6,
    build: (ctx) => {
      metal(ctx, 320, 0.7, 5000, 0.18);
      noiseHit(ctx, 2.6, 'highpass', 4500, 0.55, 0.4);
    },
  },
  {
    id: 'kit:ride', name: 'Ride', seconds: 2,
    build: (ctx) => {
      metal(ctx, 410, 0.45, 8500, 0.16);
      noiseHit(ctx, 2, 'bandpass', 9000, 0.35, 0.18, 1.5);
    },
  },
  {
    id: 'kit:shaker', name: 'Shaker', seconds: 0.25,
    build: (ctx) => {
      const src = noise(ctx, 0.25);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, 0);
      g.gain.linearRampToValueAtTime(0.5, 0.025);
      g.gain.setTargetAtTime(0, 0.03, 0.03);
      src.connect(filter(ctx, 'highpass', 5500)).connect(g).connect(ctx.destination);
      src.start(0);
    },
  },
  { id: 'kit:conga', name: 'Conga', seconds: 0.5, build: (ctx) => drum(ctx, 420, 330, 0.03, 0.09, 0.8) },
  { id: 'kit:boom', name: '808 Boom', seconds: 2.2, build: (ctx) => drum(ctx, 110, 49, 0.12, 0.7, 1) },
  {
    id: 'kit:zap', name: 'Zap', seconds: 0.4,
    build: (ctx) => {
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(2400, 0);
      osc.frequency.exponentialRampToValueAtTime(80, 0.18);
      osc.connect(filter(ctx, 'lowpass', 3000)).connect(env(ctx, 0.35, 0.06)).connect(ctx.destination);
      osc.start(0);
    },
  },
];

// ---------------------------------------------------------------- sample bank

interface BankEntry {
  name: string;
  buffer: AudioBuffer;
}
const bank = new Map<string, BankEntry>();
const reversed = new WeakMap<AudioBuffer, AudioBuffer>();
let userCounter = 0;

export function getSample(id: string | null): BankEntry | undefined {
  return id ? bank.get(id) : undefined;
}

/** Adds a user sample (dropped file, Decomposer slice, bounce) and returns its id. */
export function registerSample(name: string, buffer: AudioBuffer): string {
  const id = `user:${++userCounter}:${name}`;
  bank.set(id, { name, buffer });
  return id;
}

/** Built-in kit sounds are re-synthesized on start, so projects don't store them. */
export const isBuiltinSample = (id: string | null) => Boolean(id?.startsWith('kit:'));

/** Puts a sample back under its saved id (opening a project). */
export function restoreSample(id: string, name: string, buffer: AudioBuffer): void {
  bank.set(id, { name, buffer });
  const n = Number(/^user:(\d+):/.exec(id)?.[1]);
  if (Number.isFinite(n)) userCounter = Math.max(userCounter, n);
}

/** A reversed copy, cached per buffer. */
export function reversedBuffer(buffer: AudioBuffer): AudioBuffer {
  let rev = reversed.get(buffer);
  if (!rev) {
    rev = new AudioBuffer({ length: buffer.length, numberOfChannels: buffer.numberOfChannels, sampleRate: buffer.sampleRate });
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const src = buffer.getChannelData(c);
      const dst = rev.getChannelData(c);
      for (let i = 0; i < src.length; i++) dst[i] = src[src.length - 1 - i]!;
    }
    reversed.set(buffer, rev);
  }
  return rev;
}

let defaultKitReady: Promise<void> | null = null;

/** Synthesizes the built-in kit once (≈1 s of offline rendering). */
export function ensureDefaultKit(sampleRate = 48000): Promise<void> {
  defaultKitReady ??= (async () => {
    await Promise.all(
      RECIPES.map(async (recipe) => {
        const ctx = new OfflineAudioContext(1, Math.ceil(sampleRate * recipe.seconds), sampleRate);
        recipe.build(ctx);
        const rendered = await ctx.startRendering();
        // Gentle fade-out on the last 5 ms so every one-shot ends at zero.
        const data = rendered.getChannelData(0);
        const fade = Math.min(data.length, Math.floor(sampleRate * 0.005));
        for (let i = 0; i < fade; i++) data[data.length - 1 - i]! *= i / fade;
        bank.set(recipe.id, { name: recipe.name, buffer: rendered });
      }),
    );
  })();
  return defaultKitReady;
}

export function defaultKit(): DrumKitConfig {
  return { name: 'Leffrel Analog', pads: RECIPES.map((r) => defaultPad(r.name, r.id, r.pad)) };
}

export const cloneKit = (kit: DrumKitConfig): DrumKitConfig => JSON.parse(JSON.stringify(kit)) as DrumKitConfig;
