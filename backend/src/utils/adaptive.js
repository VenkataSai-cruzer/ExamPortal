// Adaptive difficulty engine (pure logic, unit-tested).
//
// Model from the product vision: start easy, a correct answer steps the
// difficulty up, a wrong/skipped answer steps it down. Harder questions
// are worth more points (easy 1, medium 2, hard 3), so the score reflects
// the level a student reached, not just a raw count. Questions are served
// one at a time and locked once answered — that is what makes adaptation
// meaningful (and prevents going back with knowledge of later questions).

const LEVELS = ['easy', 'medium', 'hard'];
const POINTS = { easy: 1, medium: 2, hard: 3 };

function levelIndex(difficulty) {
  const idx = LEVELS.indexOf(difficulty);
  return idx === -1 ? 1 : idx; // unknown -> medium
}

function nextDifficulty(current, wasCorrect) {
  const idx = levelIndex(current);
  const next = wasCorrect ? Math.min(idx + 1, LEVELS.length - 1) : Math.max(idx - 1, 0);
  return LEVELS[next];
}

function higherDifficulty(a, b) {
  return levelIndex(a) >= levelIndex(b) ? (LEVELS[levelIndex(a)]) : LEVELS[levelIndex(b)];
}

function pointsFor(difficulty) {
  return POINTS[difficulty] || POINTS.medium;
}

// Pick the next question from the pool: prefer the target difficulty, then
// the nearest level (easier first when stepping down would otherwise jump
// two levels). `pool` items: { id, difficulty }. `servedIds`: Set/array.
// `random` injectable for tests.
function pickNextQuestion(pool, servedIds, targetDifficulty, random = Math.random) {
  const served = servedIds instanceof Set ? servedIds : new Set(servedIds);
  const available = pool.filter((q) => !served.has(q.id));
  if (!available.length) return null;
  const target = levelIndex(targetDifficulty);
  const byDistance = [...LEVELS].sort((a, b) => {
    const da = Math.abs(levelIndex(a) - target);
    const db = Math.abs(levelIndex(b) - target);
    if (da !== db) return da - db;
    return levelIndex(a) - levelIndex(b); // prefer easier on ties
  });
  for (const level of byDistance) {
    const candidates = available.filter((q) => (q.difficulty || 'medium') === level);
    if (candidates.length) {
      return candidates[Math.floor(random() * candidates.length)];
    }
  }
  return available[Math.floor(random() * available.length)];
}

module.exports = { LEVELS, POINTS, nextDifficulty, higherDifficulty, pointsFor, pickNextQuestion, levelIndex };
