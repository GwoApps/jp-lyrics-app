import test from 'node:test';
import assert from 'node:assert/strict';
import { createForegroundCoalescer } from './foreground-coalescer.ts';

type ForegroundEvent = 'visible' | 'focus' | 'pageshow';

/** Mirror of the hook: foreground events claim; reconnect consumes. */
function makeWake() {
  const gate = createForegroundCoalescer();
  const rounds: string[] = [];
  const foreground = (event: ForegroundEvent, visible = true, online = true) => {
    if (!visible || !online) return;
    if (gate.claim()) rounds.push(event);
  };
  const online = () => { gate.consume(); rounds.push('online'); };
  const background = () => gate.background();
  return { foreground, online, background, rounds };
}

test('a single foreground activation revalidates exactly once', () => {
  const w = makeWake();
  w.foreground('visible');
  w.foreground('focus');
  w.foreground('pageshow');
  assert.deepEqual(w.rounds, ['visible']);
});

test('any foreground signal can be the one that wins the gate', () => {
  for (const winner of ['visible', 'focus', 'pageshow'] as ForegroundEvent[]) {
    const w = makeWake();
    w.foreground(winner);
    for (const later of ['visible', 'focus', 'pageshow'] as ForegroundEvent[]) w.foreground(later);
    assert.deepEqual(w.rounds, [winner], `${winner} should start the only round`);
  }
});

test('an early focus while still hidden does not consume the slot', () => {
  const w = makeWake();
  w.foreground('focus', false); // fires before visibility flips to visible
  w.foreground('visible');
  assert.deepEqual(w.rounds, ['visible']);
});

test('hidden reopens the gate for the next return', () => {
  const w = makeWake();
  w.foreground('focus');
  w.foreground('visible');
  w.background(); // hidden
  w.foreground('visible');
  assert.deepEqual(w.rounds, ['focus', 'visible']);
});

test('pagehide (+ bfcache pageshow) reopens the gate', () => {
  const w = makeWake();
  w.foreground('visible');
  w.background(); // pagehide
  w.foreground('pageshow'); // restored from bfcache: fresh activation
  assert.deepEqual(w.rounds, ['visible', 'pageshow']);
});

test('reconnect consumes the activation so following foreground events are skipped', () => {
  const w = makeWake();
  w.online();
  w.foreground('focus');
  w.foreground('visible');
  assert.deepEqual(w.rounds, ['online']);
});

test('online while hidden refreshes data; returning to foreground does not repeat it', () => {
  const w = makeWake();
  w.background(); // hidden
  w.online(); // reconnects in the background, refreshes data
  w.foreground('visible');
  w.foreground('focus');
  assert.deepEqual(w.rounds, ['online']);
});

test('reconnect after an idle foreground still triggers a check', () => {
  const w = makeWake();
  w.foreground('focus'); // gate consumed long ago
  w.online(); // reconnect is unconditional, must still check
  assert.deepEqual(w.rounds, ['focus', 'online']);
});

test('offline foreground events do not consume the slot', () => {
  const w = makeWake();
  w.foreground('visible', true, false);
  w.foreground('focus', true, false);
  assert.deepEqual(w.rounds, []);
});
