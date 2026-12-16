import type { ControllerProfile } from '../types';
import { DDJ_FLX10 } from './ddjFlx10';
import { DDJ_FLX4 } from './ddjFlx4';

export { DDJ_FLX4, DDJ_FLX10 };
export { FLX10_BEAT_FX_DIAL, FLX10_COLOR_FX_BUTTONS, FLX10_FX_CHANNEL_DIAL, FLX10_PAD_COLOR } from './ddjFlx10';
export { flx4FxChannelFromSwitch } from './ddjFlx4';
export { PAD_NOTE_BASE } from './builders';

export const CONTROLLER_PROFILES: readonly ControllerProfile[] = [DDJ_FLX4, DDJ_FLX10];
export type ControllerModel = ControllerProfile['id'];

export function profileById(id: ControllerModel): ControllerProfile {
  return id === 'DDJ-FLX10' ? DDJ_FLX10 : DDJ_FLX4;
}
