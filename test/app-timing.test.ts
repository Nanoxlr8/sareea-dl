import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FinishAction } from '../src/main/finish.ts';
import { Grouper } from '../src/main/grouper.ts';
import { isOpen, nextChange } from '../src/main/schedule.ts';
import type { TimeWindow } from '../src/app/settings.ts';

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** 2026-03-01 is a Sunday (day 0). */
const at = (day: number, time: string) => new Date(`2026-03-${String(day).padStart(2, '0')}T${time}:00`);

describe('schedule', () => {
  const night: TimeWindow = { enabled: true, start: '23:00', stop: '07:00', days: [0, 1] };
  const day: TimeWindow = { enabled: true, start: '09:30', stop: '17:00', days: [1, 2, 3, 4, 5] };

  it('inside one day', () => {
    assert.deepEqual(['09:29', '09:30', '16:59', '17:00'].map((t) => isOpen(day, at(2, t))), [false, true, true, false]);
    assert.equal(isOpen(day, at(1, '12:00')), false, 'Sunday is not chosen');
    assert.deepEqual(nextChange(day, at(2, '10:00')), at(2, '17:00'));
    assert.deepEqual(nextChange(day, at(6, '18:00')), at(9, '09:30'), 'over the weekend');
  });

  it('past midnight: the day is the one it starts on', () => {
    assert.ok(isOpen(night, at(1, '23:30')));
    assert.ok(isOpen(night, at(3, '06:00')), 'started on Monday');
    assert.ok(!isOpen(night, at(1, '06:00')), 'Saturday is not chosen');
    assert.ok(!isOpen(night, at(3, '23:30')));
    assert.deepEqual(nextChange(night, at(3, '06:00')), at(3, '07:00'));
  });

  it('equal times are the whole day; every day never changes', () => {
    const all: TimeWindow = { enabled: true, start: '00:00', stop: '00:00', days: [0, 1, 2, 3, 4, 5, 6] };
    assert.ok(isOpen(all, at(4, '00:00')) && isOpen(all, at(4, '23:59')));
    assert.equal(nextChange(all, at(4, '12:00')), null);
    assert.equal(nextChange({ ...all, days: [] }, at(4, '12:00')), null);
    assert.deepEqual(nextChange({ ...all, days: [3, 4] }, at(4, '12:00')), at(6, '00:00'), 'two days in a row are one window');
  });
});

describe('when finished', () => {
  const setup = () => {
    const log: string[] = [];
    const f = new FinishAction({ countdown: (c) => log.push(c ? String(c.seconds) : 'off'), perform: (a) => log.push(a), changed: () => log.push('reset') }, 1);
    return { f, log };
  };

  it('counts down 60 seconds after the last download, acts once, then forgets', async () => {
    const { f, log } = setup();
    f.set('sleep');
    f.update(false);
    assert.deepEqual(log, [], 'nothing was running');
    f.update(true);
    f.update(false);
    for (let i = 0; i < 100 && f.action !== 'none'; i++) await wait(50); // the clock of Windows ticks every 15 ms
    assert.deepEqual([log[0], log[59], log.slice(-3)], ['60', '1', ['off', 'reset', 'sleep']]);
    assert.equal(f.action, 'none');
    f.update(true);
    f.update(false);
    await wait(20);
    assert.equal(log.filter((x) => x === 'sleep').length, 1);
  });

  it('new work stops the countdown but not the wish; Cancel stops both', async () => {
    const { f, log } = setup();
    f.set('quit');
    f.update(true);
    f.update(false);
    f.update(true);
    await wait(100);
    assert.deepEqual(log, ['60', 'off']);
    assert.equal(f.action, 'quit');
    f.update(false);
    f.cancel();
    await wait(100);
    assert.ok(!log.includes('quit'));
    assert.equal(f.action, 'none');
  });
});

describe('Grouper', () => {
  it('hands over in one go what came within its time', async () => {
    const out: number[][] = [];
    const g = new Grouper<number>(30, (x) => out.push(x));
    g.add(1);
    g.add(2);
    await wait(60);
    g.add(3);
    await wait(60);
    g.add(4);
    g.clear();
    await wait(60);
    assert.deepEqual(out, [[1, 2], [3]]);
  });
});
