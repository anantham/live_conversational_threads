// Test intent: tests/intent/recording-live-tags.md. All names and words are synthetic.
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import LiveChecksBar from './LiveChecksBar.jsx';

let root, container;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });

const buttons = () => [...container.querySelectorAll('button')];
const button = name => buttons().find(b => (b.getAttribute('aria-label') || b.textContent).startsWith(name));
const click = name => act(async () => button(name).click());
const pin = (n, extra) => ({ id: `pin-${n}`, speaker: 'segment-67:1', excerpt: `Thought ${n}.`, status: 'open', ...extra });
const noop = () => {};
const base = { available: true, contradictionsOn: false, assumptionsOn: false, factCheckOn: false, onToggleContradictions: noop, onToggleAssumptions: noop,
  onToggleFactCheck: noop, onPinThought: noop, onSetPinStatus: noop, onRemovePin: noop };
const render = props => act(async () => root.render(<LiveChecksBar {...base} {...props} />));
/** The bar with pins that really go when removed, as on the page. */
const pageWith = first => function Page() {
  const [pins, setPins] = useState(first);
  return <LiveChecksBar {...base} thoughtPins={pins} onRemovePin={id => setPins(now => now.filter(p => p.id !== id))} />;
};

it('is one button until asked for, and one button again when closed', async () => {
  await render({ thoughtPins: [pin(1)] });
  expect(buttons()).toHaveLength(1);
  expect(button('Checks').getAttribute('aria-expanded')).toBe('false');
  await click('Checks');
  expect(button('Hide checks and pins').getAttribute('aria-expanded')).toBe('true');
  for (const name of ['Contradictions', 'Assumptions', 'Fact-check', 'Pin', 'Pins (1 open)']) expect(button(name), name).toBeDefined();
  await click('Pins (1 open)');
  expect(container.textContent).toContain('Thought 1.');
  await click('Hide checks and pins');
  expect(buttons()).toHaveLength(1);
  expect(container.textContent).not.toContain('Thought 1.');
});

it('closes the pin list with the rest, so opening again does not show it unasked', async () => {
  await render({ thoughtPins: [pin(1)] });
  await click('Checks'); await click('Pins (1 open)');
  await click('Hide checks and pins'); await click('Checks');
  expect(container.textContent).not.toContain('Thought 1.');
  expect(button('Pins (1 open)').getAttribute('aria-expanded')).toBe('false');
  await click('Pins (1 open)');
  expect(container.textContent).toContain('Thought 1.');
});

it('says while closed what is on, what is running, what was found and how many pins there are', async () => {
  await render({ contradictionsOn: true, factCheckOn: true, factCheckRunning: true, contradictionCount: 2, factCheckCount: 3, thoughtPins: [pin(1), pin(2)] });
  expect(button('Checks').textContent).toBe('Checks· 5· 2 pins');
  expect(button('Checks').getAttribute('aria-label')).toBe('Checks; Contradictions on, 2 found; Fact-check running, 3 found; 2 pins');
  expect(container.querySelectorAll('[class*="animate-pulse"]')).toHaveLength(1);
  await render({ assumptionCount: 1 });
  expect(button('Checks').getAttribute('aria-label')).toBe('Checks; Assumptions off, 1 found');
  expect(container.querySelectorAll('[class*="bg-amber"]')).toHaveLength(0);
});

it('shows an error while closed, and nothing else', async () => {
  await render({ thoughtPins: [pin(1)] });
  await click('Checks'); await click('Pins (1 open)'); await click('Hide checks and pins');
  await render({ thoughtPins: [pin(1)], error: 'synthetic refusal' });
  expect(container.querySelector('[role="status"]').textContent).toBe('synthetic refusal');
  expect(buttons()).toHaveLength(1);
  expect(container.textContent).not.toContain('Thought 1.');
});

it('opens above the header, and below it when the transcript fills the screen', async () => {
  const box = () => container.querySelector('[aria-label="Live parallel checks"] > div').className;
  await render();
  await click('Checks');
  expect(box()).toMatch(/\bbottom-full\b/);
  expect(box()).not.toMatch(/\btop-full\b/);
  await render({ below: true });
  expect(box()).toMatch(/\btop-full\b/);
  expect(box()).not.toMatch(/\bbottom-full\b/);
});

it('removes the pin asked for and no other, and keeps focus in the list', async () => {
  const Page = pageWith([pin(1), pin(2), pin(3)]);
  await act(async () => root.render(<Page />));
  await click('Checks'); await click('Pins (3 open)');
  await click('Remove pin: Thought 2.');
  expect(container.textContent).toContain('Thought 1.');
  expect(container.textContent).not.toContain('Thought 2.');
  expect(document.activeElement).toBe(button('Remove pin: Thought 3.'));
  await click('Remove pin: Thought 3.');
  expect(document.activeElement).toBe(button('Remove pin: Thought 1.'));
  await click('Remove pin: Thought 1.');
  expect(button('Pins')).toBeUndefined();
  expect(container.querySelector('[aria-label="Pinned thoughts"]')).toBeNull();
  expect(document.activeElement).toBe(button('Hide checks and pins'));
});

it('does not take the focus when a pin is added or its status changes', async () => {
  await render({ thoughtPins: [pin(1)] });
  await click('Checks'); await click('Pins (1 open)');
  button('Fact-check').focus();
  await render({ thoughtPins: [pin(1, { status: 'let_go' }), pin(2)] });
  expect(document.activeElement).toBe(button('Fact-check'));
  // Nor later, once a removal has moved it.
  await click('Remove pin: Thought 2.');
  await render({ thoughtPins: [pin(1)] });
  expect(document.activeElement).toBe(button('Remove pin: Thought 1.'));
  button('Fact-check').focus();
  await render({ thoughtPins: [pin(1), pin(3)] });
  expect(document.activeElement).toBe(button('Fact-check'));
});

it('offers no removal when the page cannot remove', async () => {
  await render({ onRemovePin: null, thoughtPins: [pin(1)] });
  await click('Checks'); await click('Pins (1 open)');
  expect(button('Remove pin')).toBeUndefined();
});

it.each([
  ['a numbered part', pin(1), null, 'Speaker 1 · part 67:'],
  ['a speaker named after the pin was made', pin(1), { 'segment-67:1': 'Mirela' }, 'Mirela:'],
  ['a label the provider gave', pin(1, { displaySpeaker: 'Speaker not identified' }), null, 'Speaker not identified:'],
])('shows %s as the transcript does', async (_what, one, speakerNames, shown) => {
  await render({ thoughtPins: [one], speakerNames });
  await click('Checks'); await click('Pins (1 open)');
  expect(container.querySelector('li p').textContent).toBe(`${shown}“Thought 1.”`);
});

it('leaves the pin key to the page: pressing Pin asks for one pin', async () => {
  const onPinThought = vi.fn();
  await render({ onPinThought });
  await click('Checks'); await click('Pin');
  expect(onPinThought).toHaveBeenCalledTimes(1);
});
