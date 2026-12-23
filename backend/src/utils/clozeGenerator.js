// Built-in offline Cloze question generator.
// Does not require API key or internet connectivity.
// Generates fill-in-the-blank MCQ questions from a passage of text.

function tokenize(text) {
  return text.replace(/[^\w\s'-]/g, ' ').split(/\s+/).filter(Boolean);
}

// Common words to skip when selecting blank targets
const STOP_WORDS = new Set([
  'the','a','an','is','are','was','were','be','been','being','have','has','had','do','does','did',
  'will','would','could','should','may','might','shall','can','need','dare','ought','used','to','of',
  'in','for','on','with','at','by','from','as','into','through','during','before','after','above',
  'below','between','out','off','over','under','again','further','then','once','here','there','when',
  'where','why','how','all','each','few','more','most','other','some','such','no','nor','not','only',
  'own','same','so','than','too','very','just','because','but','and','or','if','while','although',
  'though','since','until','unless','whether','that','which','who','whom','whose','what','this','that',
  'these','those','i','me','my','myself','we','our','ours','ourselves','you','your','yours',
  'yourself','yourselves','he','him','his','himself','she','her','hers','herself','it','its',
  'itself','they','them','their','theirs','themselves','am','is','are','was','were','been','being',
  'have','has','had','having','do','does','did','doing','a','an','the','and','but','if','or','because',
  'as','until','while','of','at','by','for','with','about','against','between','into','through',
  'during','before','after','above','below','to','from','up','down','in','out','on','off','over',
  'under','again','further','then','once','also','very','just','only','even','still','yet','already',
  'so','such','than','too','very','s','t','can','will','just','don','should','now'
]);

function isGoodBlankWord(word) {
  const w = word.toLowerCase().replace(/[^a-z]/g, '');
  if (w.length < 4) return false;
  if (STOP_WORDS.has(w)) return false;
  if (/^\d+$/.test(w)) return false;
  return true;
}

function generateDistractors(correct, allWords, count = 3) {
  const correctLower = correct.toLowerCase();
  const candidates = allWords
    .map(w => w.replace(/[^a-zA-Z]/g, ''))
    .filter(w => w.length >= 3 && w.toLowerCase() !== correctLower && isGoodBlankWord(w));
  // Deduplicate
  const unique = [...new Set(candidates.map(w => w.toLowerCase()))];
  // Shuffle
  for (let i = unique.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [unique[i], unique[j]] = [unique[j], unique[i]];
  }
  const distractors = unique.slice(0, count).map(w => w.charAt(0).toUpperCase() + w.slice(1));
  // Pad with generic distractors if needed
  while (distractors.length < count) {
    distractors.push('None');
  }
  return distractors;
}

function generateClozeQuestions(text, options = {}) {
  const { count = 5, difficulty = 'medium' } = options;
  const sentences = text.split(/[.!?]+/).map(s => s.trim()).filter(s => s.length > 20);
  const allWords = tokenize(text);

  const questions = [];
  let attempts = 0;
  const maxAttempts = Math.max(sentences.length * 30, count * 30);

  while (questions.length < count && attempts < maxAttempts) {
    attempts++;
    // Pick a random sentence
    const idx = Math.floor(Math.random() * sentences.length);
    const sentence = sentences[idx];
    const words = tokenize(sentence);

    // Find good blank candidates
    const candidates = words
      .map((w, i) => ({ word: w, index: i }))
      .filter(({ word }) => isGoodBlankWord(word));

    if (candidates.length === 0) continue;

    // Pick one candidate to blank
    const pick = candidates[Math.floor(Math.random() * candidates.length)];
    const correctAnswer = pick.word.replace(/[^a-zA-Z]/g, '');
    const correctCapitalized = correctAnswer.charAt(0).toUpperCase() + correctAnswer.slice(1);

    // Create the question text with blank
    const blankedWords = [...words];
    blankedWords[pick.index] = '_______';
    const questionText = `Fill in the blank: ${blankedWords.join(' ')}`;

    // Generate distractors
    const distractors = generateDistractors(correctAnswer, allWords, 3);

    // Build options array and shuffle
    const optionsArr = [correctCapitalized, ...distractors];
    // Shuffle options
    for (let i = optionsArr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [optionsArr[i], optionsArr[j]] = [optionsArr[j], optionsArr[i]];
    }
    const correctLetter = ['A', 'B', 'C', 'D'][optionsArr.indexOf(correctCapitalized)];

    // Avoid duplicate questions
    if (questions.some(q => q.question_text === questionText)) continue;

    questions.push({
      question_text: questionText,
      option_a: optionsArr[0],
      option_b: optionsArr[1],
      option_c: optionsArr[2],
      option_d: optionsArr[3],
      correct_option: correctLetter,
      difficulty,
      _source: 'cloze',
      _original_sentence: sentence,
    });
  }

  return questions;
}

module.exports = { generateClozeQuestions, isGoodBlankWord, tokenize };
