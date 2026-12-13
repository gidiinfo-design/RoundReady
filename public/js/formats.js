/**
 * Preset debate formats and speaker configuration helpers.
 */

export const PRESET_FORMATS = [
  {
    id: '1v1-head-to-head',
    name: '1v1 Head-to-Head',
    category: '1v1',
    description: 'Classic two-speaker 1v1 format with Opening and Rebuttal rounds.',
    speakers: [
      { id: 's1', name: 'Affirmative', phase: 'Opening Constructive', durationSeconds: 240 },
      { id: 's2', name: 'Negative', phase: 'Opening Constructive', durationSeconds: 240 },
      { id: 's3', name: 'Affirmative', phase: 'Rebuttal & Closing', durationSeconds: 180 },
      { id: 's4', name: 'Negative', phase: 'Rebuttal & Closing', durationSeconds: 180 },
    ],
  },
  {
    id: 'lincoln-douglas',
    name: 'Lincoln-Douglas (1v1)',
    category: '1v1',
    description: 'Structured 1v1 value debate with Constructive, Cross-Exam, and Rebuttals.',
    speakers: [
      { id: 'ld1', name: 'Affirmative', phase: '1AC Constructive', durationSeconds: 360 },
      { id: 'ld2', name: 'Negative', phase: 'Cross-Examination', durationSeconds: 180 },
      { id: 'ld3', name: 'Negative', phase: '1NC Constructive', durationSeconds: 420 },
      { id: 'ld4', name: 'Affirmative', phase: 'Cross-Examination', durationSeconds: 180 },
      { id: 'ld5', name: 'Affirmative', phase: '1AR Rebuttal', durationSeconds: 240 },
      { id: 'ld6', name: 'Negative', phase: 'NR Rebuttal', durationSeconds: 360 },
      { id: 'ld7', name: 'Affirmative', phase: '2AR Closing', durationSeconds: 180 },
    ],
  },
  {
    id: 'team-3v3',
    name: 'Team Debate (3v3)',
    category: 'team',
    description: 'Standard 3-on-3 team format alternating Proposition and Opposition speakers.',
    speakers: [
      { id: 't1', name: 'Prop Speaker 1', phase: 'Constructive', durationSeconds: 300 },
      { id: 't2', name: 'Opp Speaker 1', phase: 'Constructive', durationSeconds: 300 },
      { id: 't3', name: 'Prop Speaker 2', phase: 'Rebuttal', durationSeconds: 300 },
      { id: 't4', name: 'Opp Speaker 2', phase: 'Rebuttal', durationSeconds: 300 },
      { id: 't5', name: 'Prop Speaker 3', phase: 'Summary & Whip', durationSeconds: 240 },
      { id: 't6', name: 'Opp Speaker 3', phase: 'Summary & Whip', durationSeconds: 240 },
    ],
  },
  {
    id: 'british-parliamentary',
    name: 'British Parliamentary (4v4)',
    category: 'team',
    description: 'Four-team format: Opening & Closing Government and Opposition (8 speeches).',
    speakers: [
      { id: 'bp1', name: 'Prime Minister (OG)', phase: 'Opening Government', durationSeconds: 420 },
      { id: 'bp2', name: 'Leader of Opp (OO)', phase: 'Opening Opposition', durationSeconds: 420 },
      { id: 'bp3', name: 'Deputy PM (OG)', phase: 'Opening Government', durationSeconds: 420 },
      { id: 'bp4', name: 'Deputy Leader (OO)', phase: 'Opening Opposition', durationSeconds: 420 },
      { id: 'bp5', name: 'Member of Gov (CG)', phase: 'Closing Government', durationSeconds: 420 },
      { id: 'bp6', name: 'Member of Opp (CO)', phase: 'Closing Opposition', durationSeconds: 420 },
      { id: 'bp7', name: 'Gov Whip (CG)', phase: 'Closing Government', durationSeconds: 420 },
      { id: 'bp8', name: 'Opp Whip (CO)', phase: 'Closing Opposition', durationSeconds: 420 },
    ],
  },
  {
    id: 'quick-2-speaker',
    name: 'Quick 1v1 (2 Speeches)',
    category: '1v1',
    description: 'Fast two-turn debate — one speech per side.',
    speakers: [
      { id: 'q1', name: 'Speaker 1 (Pro)', phase: 'Main Argument', durationSeconds: 180 },
      { id: 'q2', name: 'Speaker 2 (Con)', phase: 'Main Argument', durationSeconds: 180 },
    ],
  },
];

export const PHASE_SUGGESTIONS = [
  'Opening Constructive',
  'Constructive',
  'Cross-Examination',
  'Rebuttal',
  'Summary & Whip',
  'Closing',
];

/**
 * Create a deep copy of a format object.
 * @param {object} format
 */
export function cloneFormat(format) {
  return {
    id: format.id,
    name: format.name,
    category: format.category || 'custom',
    description: format.description || '',
    isCustom: Boolean(format.isCustom),
    speakers: (format.speakers || []).map((s, index) => ({
      id: s.id || `spk-${index + 1}`,
      name: String(s.name || `Speaker ${index + 1}`),
      phase: String(s.phase || 'Speech'),
      durationSeconds: clampDuration(s.durationSeconds),
    })),
  };
}

/**
 * Clamp speaking duration between 5 seconds and 60 minutes (3600 seconds).
 * @param {number} seconds
 */
export function clampDuration(seconds) {
  const n = Math.round(Number(seconds));
  if (!Number.isFinite(n) || n < 5) return 5;
  if (n > 3600) return 3600;
  return n;
}

/**
 * Create a new default speaker entry.
 * @param {number} index Zero-based index
 * @param {number} durationSeconds
 */
export function createSpeaker(index, durationSeconds = 180) {
  return {
    id: `spk-${Date.now()}-${index + 1}`,
    name: `Speaker ${index + 1}`,
    phase: index < 2 ? 'Constructive' : 'Rebuttal',
    durationSeconds: clampDuration(durationSeconds),
  };
}

/**
 * Resize a speakers array to targetCount while preserving existing speakers.
 * @param {Array} speakers
 * @param {number} targetCount
 * @param {number} defaultDurationSeconds
 */
export function resizeSpeakers(speakers, targetCount, defaultDurationSeconds = 180) {
  const count = Math.max(1, Math.min(24, Math.round(Number(targetCount) || 1)));
  const current = speakers.map((s) => ({ ...s }));
  if (current.length === count) return current;
  if (current.length > count) return current.slice(0, count);

  const fallbackDuration =
    current.length > 0 ? current[current.length - 1].durationSeconds : defaultDurationSeconds;
  while (current.length < count) {
    current.push(createSpeaker(current.length, fallbackDuration));
  }
  return current;
}

/**
 * Format seconds into MM:SS or HH:MM:SS.
 * @param {number} totalSeconds
 */
export function formatSeconds(totalSeconds) {
  const safe = Math.max(0, Math.ceil(Number(totalSeconds) || 0));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;

  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  if (hours > 0) {
    return `${hours}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

/**
 * Format elapsed milliseconds (rounds down to nearest second for elapsed clocks).
 * @param {number} totalMs
 */
export function formatElapsedMs(totalMs) {
  const safeSeconds = Math.max(0, Math.floor((Number(totalMs) || 0) / 1000));
  return formatSeconds(safeSeconds);
}
