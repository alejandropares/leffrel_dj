/** Captures the pointer so drags keep tracking outside the element; ignores synthetic events without an active pointer. */
export function capturePointer(e: React.PointerEvent): void {
  try {
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
  } catch {
    // No active pointer (e.g. synthetic or already-released) — nothing to capture.
  }
}
