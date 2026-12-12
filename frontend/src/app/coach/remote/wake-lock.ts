/** The part of the Screen Wake Lock API used here (not in every browser: then nothing happens). */
interface WakeLockSentinelLike {
  released: boolean;
  release(): Promise<void>;
}
interface WakeLockLike {
  request(type: 'screen'): Promise<WakeLockSentinelLike>;
}

/**
 * Keeps the screen awake while Remote coach is on: a tablet on the music stand would otherwise dim and sleep, the tab
 * would lose its bridge, and the coach's next command would find no tab in the middle of a lesson. Browsers drop the
 * lock when the tab is hidden: it is taken again when the tab is shown, as long as it is wanted.
 */
export class ScreenWakeLock {
  private sentinel: WakeLockSentinelLike | null = null;
  private wanted = false;
  private readonly onVisibility = () => {
    if (this.wanted && this.doc.visibilityState === 'visible') void this.acquire();
  };

  constructor(private readonly doc: Document, private readonly wakeLock: WakeLockLike | undefined = (doc.defaultView?.navigator as { wakeLock?: WakeLockLike } | undefined)?.wakeLock) {}

  /** On while `on`; does nothing where the browser has no wake lock. */
  set(on: boolean): void {
    if (on === this.wanted || !this.wakeLock) return;
    this.wanted = on;
    if (on) {
      this.doc.addEventListener('visibilitychange', this.onVisibility);
      void this.acquire();
    } else {
      this.doc.removeEventListener('visibilitychange', this.onVisibility);
      const sentinel = this.sentinel;
      this.sentinel = null;
      void sentinel?.release().catch(() => undefined);
    }
  }

  private async acquire(): Promise<void> {
    if (this.sentinel && !this.sentinel.released) return;
    try {
      const sentinel = await this.wakeLock!.request('screen');
      if (this.wanted) {
        this.sentinel = sentinel;
      } else {
        await sentinel.release();
      }
    } catch {
      // Refused (battery saver, hidden tab): taken again when the tab is shown
    }
  }
}
