// Static changelog — rendered instantly, no API fetch (same rule as
// Downloads). Add an entry per release; newest first.
export interface ChangelogEntry {
  version: string;
  date: string;
  channel: 'beta' | 'stable';
  highlights: string[];
}

export const CHANGELOG: ChangelogEntry[] = [
  {
    version: '2.0.0-beta.10',
    date: '2026-12-29',
    channel: 'beta',
    highlights: [
      'Big cleanup: honest lobby/online counts, wrong-exam routes fixed',
      'Descriptive questions editable, login crash-proof, student screens fixed',
      'Faculty publish per-lab and duplicate-save fixes, dead pages removed',
    ],
  },
  {
    version: '2.0.0-beta.9',
    date: '2026-12-29',
    channel: 'beta',
    highlights: [
      'Cleanup batch: password Show/Hide everywhere, descriptive marking save fixed',
      'Students can no longer close the kiosk before the exam starts',
      'Honest version reporting and updated downloads copy',
    ],
  },
  {
    version: '0.1.0-beta.5',
    date: '2026-12-25',
    channel: 'beta',
    highlights: [
      'Visible auto-update status and manual update check',
      'Installer audit fixes',
      'Diagnostics export and local crash log',
    ],
  },
  {
    version: '0.1.0-beta.4',
    date: '2026-12-25',
    channel: 'beta',
    highlights: ['Subject/class-first grouping', 'Import and exam flow fixes'],
  },
  {
    version: '0.1.0-beta.3',
    date: '2026-12-25',
    channel: 'beta',
    highlights: ['Kiosk command fix'],
  },
  {
    version: '0.1.0-beta.1',
    date: '2026-12-25',
    channel: 'beta',
    highlights: [
      'First beta: Windows and Ubuntu lab installers',
      'Faculty Portal publish → offline lab exam → results sync',
      'CCTV one-time setup with automatic resume',
    ],
  },
];
