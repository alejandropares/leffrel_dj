/// <reference types="vite/client" />
import type { LeffrelBridge } from '@shared/ipc';

declare global {
  interface Window {
    /** Present when running inside Electron; undefined in a plain browser. */
    leffrel?: LeffrelBridge;
  }
}
