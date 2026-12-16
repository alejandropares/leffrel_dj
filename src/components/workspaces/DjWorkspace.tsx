import { ControllerSwitcher } from '@/components/dj/ControllerSwitcher';
import { DdjFlx10View, DdjFlx4View } from '@/components/dj/ControllerLayouts';
import { LibraryPanel } from '@/components/dj/LibraryPanel';
import { BeatFxPanel } from '@/components/dj/MasterSections';
import { useDjStore } from '@/store/djStore';

/** Module 2: DJ controller & live mixing. */
export function DjWorkspace() {
  const controller = useDjStore((s) => s.controller);
  return (
    <div className="flex h-full gap-3 p-3">
      <div className="flex min-w-0 flex-1 flex-col gap-3 overflow-auto">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <ControllerSwitcher />
          <BeatFxPanel variant={controller === 'DDJ-FLX10' ? 'flx10' : 'flx4'} channels={controller === 'DDJ-FLX10' ? 4 : 2} />
        </div>
        {controller === 'DDJ-FLX10' ? <DdjFlx10View /> : <DdjFlx4View />}
      </div>
      <div className="w-72 shrink-0">
        <LibraryPanel />
      </div>
    </div>
  );
}
