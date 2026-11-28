import assert from 'node:assert/strict';
import test from 'node:test';

import { PAN_STEPS, TILT_STEPS } from '../../src/constants.ts';
import { capabilitiesFrom, type Check } from '../../src/domain/capabilities.ts';
import { RANGE, resetPlan } from '../../src/domain/motion.ts';

const run = (start: { x: number; y: number }, home: { x: number; y: number }) =>
  resetPlan(home).reduce((at, [dx, dy]) => ({ x: Math.min(RANGE.x, Math.max(0, at.x + dx)), y: Math.min(RANGE.y, Math.max(0, at.y + dy)) }), start);

test('a reset reaches home from any corner', () => {
  assert.deepEqual(RANGE, { x: PAN_STEPS, y: TILT_STEPS });
  for (const start of [{ x: 0, y: 0 }, { x: PAN_STEPS, y: TILT_STEPS }, { x: 7, y: 20 }]) {
    assert.deepEqual(run(start, { x: 36, y: 14 }), { x: 36, y: 14 });
  }
});

test('a home outside the travel is brought inside it', () => {
  assert.deepEqual(run({ x: 0, y: 0 }, { x: 999, y: -5 }), { x: PAN_STEPS, y: 0 });
});

test('capabilities follow the diagnosis', () => {
  const check = (id: string, result: Check['result'], data?: Check['data']): Check => ({ id, title: id, result, detail: '', data });
  assert.deepEqual(
    capabilitiesFrom([check('video-onvif2', 'fail'), check('audio-onvif1', 'ok'), check('onvif', 'ok', { port: 5000, profile: 'P0' }), check('talk', 'fail')]),
    { videoPath: '/onvif1', sound: true, ptz: { port: 5000, profile: 'P0' }, talk: false },
  );
  assert.deepEqual(capabilitiesFrom([check('video-onvif2', 'ok')]), { videoPath: '/onvif2', sound: false, ptz: null, talk: false });
});
