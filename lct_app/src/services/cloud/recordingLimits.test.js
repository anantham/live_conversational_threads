// Test intent: tests/intent/recording-says-its-limit.md
import { expect, it } from 'vitest';
import { durationText } from './recordingLimits.js';

it.each([[300, '5 minutes'], [60, '1 minute'], [90, '1 minute 30 seconds'], [61, '1 minute 1 second'], [15, '15 seconds'], [900, '15 minutes'], [0, '0 seconds']])('%i s reads "%s"', (seconds, text) => expect(durationText(seconds)).toBe(text));
