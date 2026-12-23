const test = require('node:test');
const assert = require('node:assert');
const { generateClozeQuestions } = require('../src/utils/clozeGenerator');

test('cloze generation honors counts above the old silent 20 cap', () => {
  const passage = Array.from({ length: 80 }, (_, i) =>
    `Concept${i} explains mechanism${i} through process${i} and structure${i} in engineering systems today.`
  ).join(' ');
  const generated = generateClozeQuestions(passage, { count: 51, difficulty: 'medium' });
  assert.strictEqual(generated.length, 51);
  assert.strictEqual(new Set(generated.map((q) => q.question_text)).size, 51);
});

test('cloze generation returns fewer only when passage lacks distinct content', () => {
  const generated = generateClozeQuestions('Photosynthesis converts sunlight into chemical energy in plants.', { count: 51 });
  assert.ok(generated.length < 51);
});
