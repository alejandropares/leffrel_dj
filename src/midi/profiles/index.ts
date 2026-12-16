import type { ControllerProfile } from '../types';
import { DDJ_FLX10 } from './ddjFlx10';
import { DDJ_FLX4 } from './ddjFlx4';

export { decodePadIndex } from './ddjFlx4';
export { DDJ_FLX4, DDJ_FLX10 };

export const CONTROLLER_PROFILES: readonly ControllerProfile[] = [DDJ_FLX4, DDJ_FLX10];
export type ControllerModel = ControllerProfile['id'];

export function profileById(id: ControllerModel): ControllerProfile {
  return id === 'DDJ-FLX10' ? DDJ_FLX10 : DDJ_FLX4;
}
