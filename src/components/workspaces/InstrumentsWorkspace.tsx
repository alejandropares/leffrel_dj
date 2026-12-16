/** Module 4 is scheduled for the next build phase; this panel states what it will contain. */
export function InstrumentsWorkspace() {
  const items = [
    ['Polyphonic Subtractive / FM Synth', '2 oscillators (sine, saw, square, triangle, wavetable), unison/detune, amp & filter ADSR, multimode filter, LFO matrix, chorus/distortion.'],
    ['16-Pad Drum Machine & Sampler', 'Custom one-shots or sliced Decomposer hits, per-pad pitch/decay/filter, choke groups, 16/32-step sequencer.'],
    ['Piano Roll & MIDI Input', 'Step/note editor, computer-keyboard and USB MIDI keyboard input.'],
    ['Bounce to Audio', 'Render patterns to WAV straight onto the timeline or the DJ sampler pads.'],
  ];
  return (
    <div className="flex h-full items-center justify-center p-6">
      <div className="max-w-2xl rounded-xl bg-panel p-6 ring-1 ring-edge">
        <h2 className="mb-1 text-sm font-bold text-text">Instruments & Sound Design Rack</h2>
        <p className="mb-4 text-xs text-muted">Next build phase. It will run on the shared AudioEngine and master clock that already drive the decks.</p>
        <ul className="flex flex-col gap-3">
          {items.map(([title, text]) => (
            <li key={title} className="rounded-lg bg-panel-2/60 p-3 ring-1 ring-edge">
              <div className="text-xs font-semibold text-cyan">{title}</div>
              <div className="text-[11px] text-muted">{text}</div>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
