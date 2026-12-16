// @vitest-environment jsdom
// Test intent:
// - Requests navigator.wakeLock.request('screen') while active (recording), re-acquires on
//   visibilitychange when returning to a visible tab, and releases on pause/stop or unmount.
// - Safely releases an in-flight wake lock if the component deactivates/unmounts before the promise settles.
// - No-ops cleanly on browsers without navigator.wakeLock.

import { act } from 'react';
import PropTypes from 'prop-types';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useScreenWakeLock } from './useScreenWakeLock.js';

function Harness({ active }) {
  useScreenWakeLock(active);
  return <div>{active ? 'recording' : 'idle'}</div>;
}
Harness.propTypes = { active: PropTypes.bool };

let root, container, originalWakeLock;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  originalWakeLock = navigator.wakeLock;
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  Object.defineProperty(navigator, 'wakeLock', { configurable: true, writable: true, value: originalWakeLock });
  vi.restoreAllMocks();
});

function makeSentinel() {
  const listeners = new Map();
  const sentinel = {
    released: false,
    addEventListener: vi.fn((type, fn) => listeners.set(type, fn)),
    release: vi.fn(async () => {
      sentinel.released = true;
      listeners.get('release')?.();
    }),
    emitRelease() {
      sentinel.released = true;
      listeners.get('release')?.();
    },
  };
  return sentinel;
}

describe('useScreenWakeLock', () => {
  it('acquires on active=true, re-acquires on visibilitychange after release, and releases on pause/unmount', async () => {
    const sentinels = [makeSentinel(), makeSentinel()];
    let idx = 0;
    const request = vi.fn(async () => sentinels[idx++]);
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, writable: true, value: { request } });

    await act(async () => root.render(<Harness active={false} />));
    expect(request).not.toHaveBeenCalled();

    await act(async () => root.render(<Harness active />));
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith('screen');

    // Simulate OS/Safari releasing wake lock while backgrounded, then returning visible.
    sentinels[0].emitRelease();
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(request).toHaveBeenCalledTimes(2);

    // Pause / stop releases the active sentinel.
    await act(async () => root.render(<Harness active={false} />));
    expect(sentinels[1].release).toHaveBeenCalledTimes(1);
  });

  it('releases immediately if unmounted while request() is still pending', async () => {
    let resolveLock;
    const sentinel = makeSentinel();
    const request = vi.fn(() => new Promise(resolve => { resolveLock = resolve; }));
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, writable: true, value: { request } });

    await act(async () => root.render(<Harness active />));
    expect(request).toHaveBeenCalledTimes(1);

    await act(async () => root.unmount());
    await act(async () => { resolveLock(sentinel); });
    expect(sentinel.release).toHaveBeenCalledTimes(1);
    root = createRoot(container);
  });

  it('no-ops cleanly when navigator.wakeLock is unavailable', async () => {
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, writable: true, value: undefined });
    await expect(act(async () => root.render(<Harness active />))).resolves.not.toThrow();
  });
});
