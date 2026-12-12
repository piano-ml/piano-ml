import { ScreenWakeLock } from './wake-lock';

describe('ScreenWakeLock', () => {
  const sentinel = () => ({ released: false, release: vi.fn(async function (this: { released: boolean }) { this.released = true; }) });

  it('holds the screen awake while on, releases it when off, and takes it again when the tab is shown', async () => {
    let visibility = 'visible';
    const doc = Object.assign(new EventTarget(), { get visibilityState() { return visibility; } }) as unknown as Document;
    const held: ReturnType<typeof sentinel>[] = [];
    const wakeLock = { request: vi.fn(async () => { const s = sentinel(); held.push(s); return s; }) };
    const lock = new ScreenWakeLock(doc, wakeLock);

    lock.set(true);
    await Promise.resolve();
    expect(wakeLock.request).toHaveBeenCalledTimes(1);

    held[0].released = true; // the browser dropped it: the tab was hidden
    visibility = 'visible';
    doc.dispatchEvent(new Event('visibilitychange'));
    await Promise.resolve();
    expect(wakeLock.request).toHaveBeenCalledTimes(2);

    lock.set(false);
    await Promise.resolve();
    expect(held[1].release).toHaveBeenCalled();
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(wakeLock.request).toHaveBeenCalledTimes(2); // not wanted any more
  });

  it('does nothing where the browser has no wake lock', () => {
    expect(() => new ScreenWakeLock(new EventTarget() as unknown as Document, undefined).set(true)).not.toThrow();
  });
});
