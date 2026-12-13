import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PRESET_FORMATS,
  resizeSpeakers,
  formatSeconds,
  formatElapsedMs,
} from '../public/js/formats.js';
import { DebateTimerEngine } from '../public/js/timer-engine.js';

const twoSpeakerFormat = {
  id: 'test-1v1',
  name: 'Test 1v1',
  speakers: [
    { id: 'a', name: 'Speaker A', phase: 'Constructive', durationSeconds: 60 },
    { id: 'b', name: 'Speaker B', phase: 'Rebuttal', durationSeconds: 40 },
  ],
};

test('formats helper functions format time and resize speakers accurately', () => {
  assert.equal(formatSeconds(0), '00:00');
  assert.equal(formatSeconds(65), '01:05');
  assert.equal(formatSeconds(3661), '1:01:01');
  assert.equal(formatElapsedMs(5900), '00:05');

  const expanded = resizeSpeakers(twoSpeakerFormat.speakers, 4);
  assert.equal(expanded.length, 4);
  assert.equal(expanded[0].name, 'Speaker A');
  assert.equal(expanded[3].name, 'Speaker 4');

  const shrunk = resizeSpeakers(expanded, 1);
  assert.equal(shrunk.length, 1);
  assert.equal(shrunk[0].name, 'Speaker A');

  assert.ok(PRESET_FORMATS.some((f) => f.category === '1v1'));
  assert.ok(PRESET_FORMATS.some((f) => f.category === 'team'));
});

test('color zones transition from plenty (green) -> warning (yellow) -> expired (red)', () => {
  const engine = new DebateTimerEngine(twoSpeakerFormat, {
    warningSeconds: 20,
    autoAdvance: true,
    autoAdvanceDelayMs: 1500,
    autoStartNext: true,
  });

  assert.equal(engine.getColorZone(), 'plenty');
  engine.start(1000);

  // Advance 39s -> 21s left (still plenty)
  let ev = engine.tick(40_000);
  assert.equal(ev.warningTriggered, false);
  assert.equal(engine.getColorZone(), 'plenty');

  // Advance 1s -> 20s left (warning triggered!)
  ev = engine.tick(41_000);
  assert.equal(ev.warningTriggered, true);
  assert.equal(engine.getColorZone(), 'warning');

  // Advance 20s -> 0s left (expired hold -> red!)
  ev = engine.tick(61_000);
  assert.equal(ev.expiredTriggered, true);
  assert.equal(engine.status, 'expired_hold');
  assert.equal(engine.getColorZone(), 'expired');
  assert.equal(engine.getTotalElapsedMs(), 60_000);

  // Advance 1.5s hold -> auto-advances to Speaker 2 in plenty zone
  ev = engine.tick(62_500);
  assert.equal(ev.autoAdvanced, true);
  assert.equal(engine.currentSpeakerIndex, 1);
  assert.equal(engine.status, 'running');
  assert.equal(engine.getColorZone(), 'plenty');
  assert.equal(engine.remainingMs, 40_000);
});

test('pause, resume, reset current speaker, and skip speaker preserve accurate elapsed time', () => {
  const engine = new DebateTimerEngine(twoSpeakerFormat, {
    warningSeconds: 10,
    autoAdvance: true,
    autoAdvanceDelayMs: 0,
    autoStartNext: true,
  });

  engine.start(0);
  engine.tick(15_000); // 15s spoken
  assert.equal(engine.remainingMs, 45_000);

  assert.equal(engine.pause(15_000), true);
  assert.equal(engine.status, 'paused');

  // Time passing while paused must not reduce remaining time
  engine.tick(25_000);
  assert.equal(engine.remainingMs, 45_000);

  assert.equal(engine.resume(25_000), true);
  engine.tick(30_000); // +5s => 20s total spoken
  assert.equal(engine.remainingMs, 40_000);
  assert.equal(engine.getTotalElapsedMs(), 20_000);

  // Skip to Speaker 2
  const skip1 = engine.skipSpeaker(30_000);
  assert.equal(skip1.advanced, true);
  assert.equal(skip1.completed, false);
  assert.equal(engine.currentSpeakerIndex, 1);
  assert.equal(engine.speakerLogs[0].outcome, 'skipped');
  assert.equal(engine.speakerLogs[0].elapsedMs, 20_000);

  // Run Speaker 2 for 10s then reset current speaker only
  engine.tick(40_000);
  assert.equal(engine.getTotalElapsedMs(), 30_000);
  engine.resetCurrentSpeaker();
  assert.equal(engine.remainingMs, 40_000);
  assert.equal(engine.getTotalElapsedMs(), 20_000); // Speaker 1 elapsed preserved!
  assert.equal(engine.status, 'paused');

  // Skip Speaker 2 completes debate and produces history record
  const skip2 = engine.skipSpeaker(40_000);
  assert.equal(skip2.completed, true);
  assert.ok(skip2.completedRecord);
  assert.equal(skip2.completedRecord.totalElapsedMs, 20_000);
  assert.equal(skip2.completedRecord.speakers.length, 2);
});

test('completing final speaker naturally records history once and enters completed red state', () => {
  const engine = new DebateTimerEngine(twoSpeakerFormat, {
    warningSeconds: 10,
    autoAdvance: true,
    autoAdvanceDelayMs: 0,
    autoStartNext: true,
  });

  engine.start(0);
  engine.tick(60_000); // Speaker 1 finishes & instant auto-advance to Speaker 2
  assert.equal(engine.currentSpeakerIndex, 1);

  const ev = engine.tick(100_000); // Speaker 2 finishes 40s
  assert.equal(ev.expiredTriggered, true);
  assert.equal(ev.debateCompleted, true);
  assert.ok(ev.completedRecord);
  assert.equal(engine.status, 'completed');
  assert.equal(engine.getColorZone(), 'expired');
  assert.equal(ev.completedRecord.totalElapsedMs, 100_000);
  assert.equal(ev.completedRecord.speakers[0].outcome, 'expired');
  assert.equal(ev.completedRecord.speakers[1].outcome, 'expired');
});

test('effective warning threshold clamps gracefully when speech is shorter than warning time', () => {
  const shortFormat = {
    id: 'short',
    name: 'Short',
    speakers: [{ id: 's1', name: 'One', phase: 'Blitz', durationSeconds: 20 }],
  };
  const engine = new DebateTimerEngine(shortFormat, { warningSeconds: 30 });
  assert.equal(engine.getEffectiveWarningMs(20_000), 10_000);
  assert.equal(engine.getColorZone(), 'plenty');
});
