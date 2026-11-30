// Test intent: tests/intent/map-view-download-audio.md
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import GeneratedMapNotice from './GeneratedMapNotice.jsx';

const audio = value => ({ state: 'off', kind: null, count: 0, partial: false, busy: false, saving: false, asked: false, message: '', download: vi.fn(), retry: vi.fn(), ...value });
let root, host;
beforeEach(() => { globalThis.IS_REACT_ACT_ENVIRONMENT = true; host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const show = async value => { const given = audio(value), map = vi.fn(); await act(async () => root.render(<GeneratedMapNotice audio={given} onDownloadMap={map} />)); return { given, map }; };
const buttons = () => [...host.querySelectorAll('button')].map(b => b.textContent);
const press = text => act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === text).click());
const status = () => host.querySelector('[role="status"]').textContent;

it('always says the copy is not saved and offers the map; a text map gets nothing about audio', async () => {
  for (const state of ['off', 'checking']) {
    const { map } = await show({ state });
    expect(host.textContent).toContain('Map copy · kept in this view · not saved');
    expect(buttons()).toEqual(['Download map']); expect(status()).toBe('');
    await press('Download map'); expect(map).toHaveBeenCalledTimes(1);
  }
});
it.each([
  ['one part', { kind: 'file', count: 1 }, 'Download audio', 'Audio saved in this browser'],
  ['600 slices, still one press', { kind: 'joined', count: 600 }, 'Download audio', 'Audio saved in this browser'],
  ['partial', { kind: 'joined', count: 600, partial: true }, 'Download partial audio', 'Partial audio saved in this browser'],
  ['a zip, named as one', { kind: 'zip', count: 7 }, 'Download audio (zip of 7 parts)', 'Audio saved in this browser'],
  ['a partial zip', { kind: 'zip', count: 7, partial: true }, 'Download partial audio (zip of 7 parts)', 'Partial audio saved in this browser'],
])('%s', async (_, value, label, words) => {
  const { given } = await show({ state: 'ready', ...value });
  expect(status()).toBe(words); expect(buttons()).toEqual([label, 'Download map']);
  await press(label); expect(given.download).toHaveBeenCalledTimes(1); expect(given.retry).not.toHaveBeenCalled();
});
it('says when it is preparing several parts, and not for one', async () => {
  await show({ state: 'ready', kind: 'joined', count: 2, busy: true });
  expect(status()).toBe('Preparing the audio…'); expect(host.querySelector('button').getAttribute('aria-disabled')).toBe('true');
  await show({ state: 'ready', kind: 'file', count: 1, busy: true }); expect(status()).toBe('Audio saved in this browser');
  await show({ state: 'ready', kind: 'file', count: 1 }); expect(host.querySelector('button').hasAttribute('aria-disabled')).toBe(false);
});
it('no audio saved: says so and has no link', async () => {
  await show({ state: 'none' });
  expect(status()).toBe('No audio saved in this browser'); expect(buttons()).toEqual(['Download map']);
});
it('a failed check does not read as "no audio" and can be repeated', async () => {
  const { given } = await show({ state: 'error' });
  expect(status()).toBe('Could not check for audio saved in this browser'); expect(host.textContent).not.toContain('No audio');
  await press('Check again'); expect(given.retry).toHaveBeenCalledTimes(1); expect(given.download).not.toHaveBeenCalled();
  await show({ state: 'error', busy: true }); expect(status()).toBe('Checking for audio saved in this browser…');
});
it('says when the recording is still being saved, so a long wait is not silence', async () => {
  await show({ state: 'checking', saving: true });
  expect(status()).toBe('Waiting for this recording to finish saving…'); expect(buttons()).toEqual(['Download map']);
});
it('after a press that found nothing, the button stays to check again', async () => {
  const { given } = await show({ state: 'none', asked: true }); expect(status()).toBe('No audio saved in this browser');
  await press('Check again'); expect(given.retry).toHaveBeenCalledTimes(1);
  await show({ state: 'none', asked: true, busy: true }); expect(status()).toBe('Checking for audio saved in this browser…');
});
it('a message is announced, and goes', async () => {
  await show({ state: 'ready', kind: 'file', count: 1, message: 'Nothing was downloaded.' });
  expect(host.querySelector('[role="alert"]').textContent).toBe('Nothing was downloaded.');
  await show({ state: 'ready', kind: 'file', count: 1 }); expect(host.querySelector('[role="alert"]')).toBeNull();
});
it('whoever pressed the button keeps the focus through every answer', async () => {
  await show({ state: 'ready', kind: 'joined', count: 2 });
  const button = host.querySelector('button'); button.focus();
  for (const value of [{ state: 'ready', kind: 'joined', count: 2, busy: true }, { state: 'ready', kind: 'file', count: 1 }, { state: 'none', asked: true, message: 'That audio is no longer saved in this browser.' }, { state: 'none', asked: true, busy: true }, { state: 'none', asked: true }, { state: 'error' }, { state: 'error', busy: true }, { state: 'ready', kind: 'zip', count: 3 }]) {
    await show(value); expect(document.activeElement).toBe(button);
  }
});
