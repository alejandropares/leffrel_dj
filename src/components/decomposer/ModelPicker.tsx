import type { OutputFormat, SeparationEngine } from '@/services/backendClient';
import { useDecomposerStore } from '@/store/decomposerStore';

const ENGINES: { id: SeparationEngine; title: string; stems: string; hint: string }[] = [
  { id: 'demucs', title: 'Demucs', stems: 'htdemucs_6s · 6 stems', hint: 'One pass for vocals, drums, bass, guitar, piano and other. Fastest.' },
  { id: 'bs_roformer', title: 'BS-RoFormer', stems: 'vocals + Demucs', hint: 'Cleanest vocals and instrumental. Demucs then splits the instrumental.' },
  { id: 'mel_roformer', title: 'Mel-Band RoFormer', stems: 'vocals + Demucs', hint: 'Alternative RoFormer vocals, often smoother on dense mixes.' },
];

const QUALITY: { shifts: number; label: string; title: string }[] = [
  { shifts: 0, label: 'Fast', title: 'No random shifts' },
  { shifts: 1, label: 'Normal', title: '1 shift pass (default)' },
  { shifts: 2, label: 'High', title: '2 shift passes — about 2× slower' },
  { shifts: 5, label: 'Max', title: '5 shift passes — about 5× slower, slightly cleaner' },
];

function Download({ downloaded }: { downloaded: boolean | null | undefined }) {
  if (downloaded === undefined) return null;
  return downloaded ? (
    <span className="text-[9px] text-lime">● on disk</span>
  ) : (
    <span className="text-[9px] text-amber" title="The checkpoint downloads automatically the first time; progress shows under the bar">
      ↓ downloads on first use
    </span>
  );
}

/** Model and output settings for the next separation. */
export function ModelPicker({ disabled }: { disabled: boolean }) {
  const options = useDecomposerStore((s) => s.options);
  const setOptions = useDecomposerStore((s) => s.setOptions);
  const health = useDecomposerStore((s) => s.health);
  const models = useDecomposerStore((s) => s.models);
  const separatorInstalled = health ? health.engines.audio_separator || Boolean(health.test_mode) : true;
  const demucsInstalled = health ? health.engines.demucs || Boolean(health.test_mode) : true;

  const toggle = (key: 'splitVocals' | 'splitDrums', label: string, detail: string, downloaded: boolean | undefined) => (
    <label
      className={`flex flex-1 cursor-pointer items-start gap-2 rounded-lg px-3 py-2 ring-1 transition-colors ${options[key] ? 'bg-magenta/10 ring-magenta/50' : 'ring-edge hover:bg-panel-2'} ${!separatorInstalled ? 'cursor-not-allowed opacity-50' : ''}`}
      title={separatorInstalled ? undefined : 'Needs audio-separator (npm run backend:setup)'}
    >
      <input type="checkbox" className="mt-0.5 accent-magenta" disabled={disabled || !separatorInstalled} checked={options[key]} onChange={(e) => setOptions({ [key]: e.target.checked })} />
      <span className="flex flex-col gap-0.5">
        <span className="text-[11px] font-semibold text-text">{label}</span>
        <span className="text-[10px] text-muted">{detail}</span>
        <Download downloaded={downloaded} />
      </span>
    </label>
  );

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-3 gap-2">
        {ENGINES.map((engine) => {
          const installed = engine.id === 'demucs' ? demucsInstalled : demucsInstalled && separatorInstalled;
          const selected = options.engine === engine.id;
          const info = models?.engines.find((m) => m.id === engine.id);
          return (
            <button
              key={engine.id}
              type="button"
              disabled={disabled || !installed}
              onClick={() => setOptions({ engine: engine.id })}
              className={`flex flex-col items-start gap-1 rounded-lg px-3 py-2 text-left ring-1 transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                selected ? 'bg-cyan/10 ring-cyan shadow-[0_0_14px_rgba(0,229,255,0.15)]' : 'ring-edge hover:bg-panel-2'
              }`}
              title={installed ? engine.hint : 'Not installed — run npm run backend:setup'}
            >
              <span className="flex w-full items-center gap-2">
                <span className={`h-2.5 w-2.5 rounded-full ring-2 ${selected ? 'bg-cyan ring-cyan/40' : 'ring-edge'}`} />
                <span className="text-[12px] font-semibold text-text">{engine.title}</span>
              </span>
              <span className="text-[10px] text-cyan">{engine.stems}</span>
              <span className="text-[10px] leading-snug text-muted">{engine.hint}</span>
              <Download downloaded={info ? info.downloaded : undefined} />
            </button>
          );
        })}
      </div>
      <div className="flex gap-2">
        {toggle('splitVocals', 'Lead / backing vocals', 'Karaoke Mel-Band RoFormer', models?.options.split_vocals.downloaded)}
        {toggle('splitDrums', 'Kick / snare / toms / cymbals', 'MDX23C DrumSep', models?.options.split_drums.downloaded)}
      </div>
      <div className="flex flex-wrap items-center gap-4">
        <div className="flex items-center gap-2">
          <span className="text-[10px] font-bold uppercase tracking-widest text-muted">Quality</span>
          <div className="flex overflow-hidden rounded ring-1 ring-edge">
            {QUALITY.map((q) => (
              <button
                key={q.shifts}
                disabled={disabled}
                title={`${q.title}${options.engine === 'demucs' ? '' : ' (applies to the Demucs pass)'}`}
                className={`px-2 py-1 text-[10px] ${options.shifts === q.shifts ? 'bg-cyan font-semibold text-bg' : 'text-muted hover:text-text'}`}
                onClick={() => setOptions({ shifts: q.shifts })}
              >
                {q.label}
              </button>
            ))}
          </div>
        </div>
        <label className="flex items-center gap-2">
          <span className="text-[10px] font-bold uppercase tracking-widest text-muted">Format</span>
          <select
            className="rounded bg-panel-2 px-2 py-1 text-[11px] text-text ring-1 ring-edge"
            disabled={disabled}
            value={options.outputFormat}
            onChange={(e) => setOptions({ outputFormat: e.target.value as OutputFormat })}
          >
            <option value="wav24">WAV 24-bit</option>
            <option value="wav32f">WAV 32-bit float</option>
            <option value="wav16">WAV 16-bit</option>
          </select>
        </label>
      </div>
    </div>
  );
}
