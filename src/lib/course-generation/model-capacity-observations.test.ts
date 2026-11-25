// @vitest-environment node
import { expect, it } from 'vitest';
import { createModelCapacityObservations } from './model-capacity-observations';

it('distinguishes an instantaneous peak from a healthy minute with successful model responses', () => {
  const observations = createModelCapacityObservations();
  const held = Array.from({ length: 5 }, () => observations.start());
  observations.sample(0, true, 9);
  held[4]!(true);
  for (let at = 10_000; at <= 50_000; at += 10_000) observations.sample(at, true, 9);
  expect(observations.snapshot()).toEqual({ active: 4, peak: 5, sustained: null });
  observations.sample(60_000, true, 9);
  expect(observations.snapshot().sustained).toMatchObject({ low: 4, high: 5, completed: 1, revision: 9 });
  held.forEach(end => end(true));
});

it('breaks the measurement window on pressure, missing samples and failed requests', () => {
  const observations = createModelCapacityObservations();
  observations.start();
  observations.sample(0, true, 1);
  for (const at of [10_000, 20_000, 30_000, 65_000, 75_000, 85_000, 95_000, 105_000]) {
    observations.start()(at !== 85_000);
    observations.sample(at, at !== 20_000, 1);
  }
  expect(observations.snapshot().sustained).toBeNull();
});
