// Test intent: tests/intent/note-to-audio.md. All words are synthetic.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ConversationTranscriptPanel from './ConversationTranscriptPanel.jsx';

let root, container, scrolled;
const token = (text, speaker, startMs) => ({ text, speaker, startMs, endMs: startMs == null ? null : startMs + 900 });
const finalTokens = [token('One.', 'A', 0), token('\nTwo.', 'B', 10_000), token('\nThree.', 'A', 20_000), token('\nUntimed.', 'C', null), token('\nFour.', 'B', 30_000)];
const transcript = { finalText: 'x', partialText: '', finalTokens, partialTokens: [] };
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true; scrolled = [];
  Element.prototype.scrollIntoView = vi.fn(function () { scrolled.push(this.textContent); });
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); delete Element.prototype.scrollIntoView; });
const render = props => act(async () => root.render(<ConversationTranscriptPanel transcript={transcript} minimized={false} onMinimize={() => {}} onFullscreen={() => {}} {...props} />));
const marked = () => [...container.querySelectorAll('[aria-current="true"]')].map(e => e.textContent.replace(/^Speaker \w/, '').trim());

it('marks nothing unless asked', async () => { await render(); expect(marked()).toEqual([]); expect(scrolled).toEqual([]); });

it.each([
  ['inside one line', { start: 12, end: 15 }, ['Two.']],
  ['from a line start to the next', { start: 10, end: 20 }, ['Two.']],
  ['over several lines', { start: 12, end: 31 }, ['Two.', 'Three.', 'Four.']],
  ['without an end', { start: 20, end: null }, ['Three.']],
  ['with an end before its start', { start: 20, end: 3 }, ['Three.']],
  ['in the last line', { start: 99, end: 100 }, ['Four.']],
])('marks the lines of a passage %s, and brings the first into view', async (_what, locate, lines) => {
  await render({ locate });
  expect(marked()).toEqual(lines);
  expect(scrolled).toHaveLength(1); expect(scrolled[0]).toContain(lines[0]);
});

it('brings it into view again when asked again, and after being expanded, but not when words arrive or a speaker is named', async () => {
  const locate = { start: 10, end: 19, key: 1 };
  await render({ locate, minimized: true });
  expect(scrolled).toEqual([]);
  await render({ locate }); expect(scrolled).toHaveLength(1);
  await render({ locate, transcript: { ...transcript, finalTokens: [...finalTokens, token('\nFive.', 'A', 40_000)] } });
  await render({ locate, speakerNames: { B: 'Mirela' } });
  expect(scrolled).toHaveLength(1);
  await render({ locate: { ...locate, key: 2 } }); expect(scrolled).toHaveLength(2);
});

it('new words do not pull the list down after that, until the reader is back at its end', async () => {
  await render();
  const list = container.querySelector('[aria-label="Transcript history"]');
  Object.defineProperties(list, { scrollHeight: { configurable: true, value: 1000 }, clientHeight: { configurable: true, value: 100 } });
  const words = n => ({ ...transcript, finalTokens: [...finalTokens, token(`\nNew ${n}.`, 'A', 40_000 + n)] });
  await render({ transcript: words(1) }); expect(list.scrollTop).toBe(1000); // following, as before
  const locate = { start: 0, end: 5, key: 1 }, same = words(1);
  await render({ transcript: same });
  list.scrollTop = 0; await render({ transcript: same, locate });
  await render({ transcript: words(2), locate });
  expect(list.scrollTop).toBe(0);
  list.scrollTop = 880; await act(async () => list.dispatchEvent(new Event('scroll', { bubbles: true })));
  await render({ transcript: words(3), locate }); expect(list.scrollTop).toBe(1000);
});

it('marks a line that also carries a pin, over the pin\'s own colour', async () => {
  await render({ thoughtPins: [{ id: 'p', lineId: 1, status: 'open' }], locate: { start: 10, end: 19 } });
  const line = container.querySelector('[aria-current="true"]');
  expect(line.textContent).toContain('Two.'); expect(line.textContent).toContain('Pinned');
  expect(line.className).toContain('border-amber-500'); expect(line.className).not.toContain('border-violet-400');
  expect(scrolled).toHaveLength(1);
});

it('a passage already shown is not brought back when the transcript is minimized and expanded, and stops no following', async () => {
  const locate = { start: 10, end: 19, key: 1 };
  await render({ locate }); expect(scrolled).toHaveLength(1);
  const list = () => container.querySelector('[aria-label="Transcript history"]');
  await act(async () => list().dispatchEvent(new Event('scroll', { bubbles: true }))); // back at the end: following again
  await render({ locate, minimized: true }); await render({ locate });
  expect(scrolled).toHaveLength(1); expect(marked()).toEqual(['Two.']);
  Object.defineProperties(list(), { scrollHeight: { configurable: true, value: 1000 }, clientHeight: { configurable: true, value: 100 } });
  await render({ locate, transcript: { ...transcript, finalTokens: [...finalTokens, token('\nFive.', 'A', 40_000)] } });
  expect(list().scrollTop).toBe(1000);
});
