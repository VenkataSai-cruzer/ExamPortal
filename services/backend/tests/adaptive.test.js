const { test } = require('node:test');
const assert = require('node:assert');
const { nextDifficulty, higherDifficulty, pointsFor, pickNextQuestion } = require('../src/utils/adaptive');

test('difficulty steps up on correct, down on wrong, clamped', () => {
  assert.strictEqual(nextDifficulty('easy', true), 'medium');
  assert.strictEqual(nextDifficulty('medium', true), 'hard');
  assert.strictEqual(nextDifficulty('hard', true), 'hard');
  assert.strictEqual(nextDifficulty('hard', false), 'medium');
  assert.strictEqual(nextDifficulty('medium', false), 'easy');
  assert.strictEqual(nextDifficulty('easy', false), 'easy');
});

test('points weight by difficulty', () => {
  assert.strictEqual(pointsFor('easy'), 1);
  assert.strictEqual(pointsFor('medium'), 2);
  assert.strictEqual(pointsFor('hard'), 3);
  assert.strictEqual(higherDifficulty('easy', 'hard'), 'hard');
  assert.strictEqual(higherDifficulty('hard', 'easy'), 'hard');
});

test('picker prefers target difficulty and never repeats served', () => {
  const pool = [
    { id: 1, difficulty: 'easy' }, { id: 2, difficulty: 'medium' },
    { id: 3, difficulty: 'hard' }, { id: 4, difficulty: 'hard' },
  ];
  assert.strictEqual(pickNextQuestion(pool, [], 'easy', () => 0).id, 1);
  assert.strictEqual(pickNextQuestion(pool, [1], 'medium', () => 0).id, 2);
  const hard = pickNextQuestion(pool, [1, 2], 'hard', () => 0);
  assert.ok([3, 4].includes(hard.id));
  // Target exhausted -> nearest level, easier first on tie
  assert.strictEqual(pickNextQuestion(pool, [3, 4], 'hard', () => 0).id, 2);
  assert.strictEqual(pickNextQuestion(pool, [1, 2, 3, 4], 'easy', () => 0), null);
});
