// @vitest-environment jsdom
// Test intent: tests/intent/recording-says-its-limit.md
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import RecordingTimeLeft from './RecordingTimeLeft.jsx';

let host, root;
beforeEach(() => { globalThis.IS_REACT_ACT_ENVIRONMENT = true; host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });
const show = ms => { act(() => root.render(<RecordingTimeLeft ms={ms} />)); const [seen, said] = host.querySelectorAll('p'); return [seen.textContent, said.textContent, /amber/.test(seen.className)]; };

it('is quiet until the last minute, then amber and plain', () => {
  expect(show(300000)).toEqual(['5:00 left', '', false]);
  expect(show(60001)).toEqual(['1:01 left', '', false]);
  expect(show(60000)).toEqual(['1:00 left, then recording stops', '1 minute or less left. The recording then stops by itself, and nothing after that is recorded.', true]);
  expect(show(1)[0]).toBe('0:01 left, then recording stops');
  expect(show(-5)[0]).toBe('0:00 left, then recording stops');
});
it('is said aloud twice, not every second', () => {
  const said = new Set(Array.from({ length: 61 }, (_, i) => show((60 - i) * 1000)[1]));
  expect([...said].map(text => text.split(' left')[0])).toEqual(['1 minute or less', '15 seconds or less']);
  expect(show(15000)[1]).toContain('15 seconds');
  expect(show(16000)[1]).toContain('1 minute');
});
it('without a limit it says nothing, and the region that is announced is there already', () => {
  act(() => root.render(<RecordingTimeLeft ms={null} />));
  expect(host.textContent).toBe(''); const region = host.querySelector('[role=status]');
  show(40000); expect(host.querySelector('[role=status]')).toBe(region);
});
it('afterwards it says that the limit ended it', () => {
  act(() => root.render(<RecordingTimeLeft ms={null} ended="It stopped." />));
  expect(host.querySelector('p').textContent).toBe('It stopped.'); expect(host.querySelector('p').className).toContain('amber');
});
