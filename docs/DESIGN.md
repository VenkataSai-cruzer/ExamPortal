# ExamPortal design system

How the UI stays consistent — the same discipline real product teams use.

## Principles
- **Offline first.** No external fonts, icons, or CDN assets. System font
  stack and inline SVG icons only, so the lab UI works with no internet.
- **One name.** The product is **ExamPortal** everywhere a user can see.
  "CBT" survives only in internal identifiers (env vars, storage keys).
- **Flags are evidence.** Warning colours mean "look here", never
  "guilty". Copy must keep that tone.
- **Every screen answers three questions:** Where am I (page title +
  document title)? What can I do (primary action)? What happened
  (toast / live feed)?

## Tokens
- Colours, radii, and shadows live in `frontend/tailwind.config.js`
  (`brand`, `navy`, `shadow-card*`). Do not hard-code hex values in pages.
- Shared component classes live in `frontend/src/index.css`:
  `.btn-primary/.btn-secondary/.btn-danger/.btn-ghost`, `.input`,
  `.label`, `.card`, `.badge*`, `.page-title/.page-subtitle`,
  `.sidebar-nav-item*`.

## Shared components (`frontend/src/components/`)
- `ui.tsx` — `PageHeader`, `EmptyState` (always with a next action),
  `SkeletonRows`, `Spinner`. New pages use these instead of ad-hoc
  "Loading…" text or bare empty tables.
- `Modal.tsx` — Escape/backdrop close, focus management, scroll lock,
  `role="dialog"`. All dialogs go through it (or `ConfirmDialog`).
- `CommandPalette.tsx` — Ctrl/Cmd+K quick navigation.
- `ErrorBoundary.tsx` — a crash shows a recoverable message, never a
  blank screen, and reassures students their answers are saved.

## States every list page must handle
1. Loading → `SkeletonRows`
2. Empty → `EmptyState` with the action that fills it
3. Error → toast with a human message (`apiErrorMessage`)
4. Loaded → table/cards with hover feedback and status badges

## Accessibility baseline
- Visible focus rings (`:focus-visible` in `index.css`), labelled icon
  buttons, `aria-modal` dialogs, reduced-motion support, print styles
  for results/reports.
- Colour is never the only signal: statuses also have text labels.

## Copy
- Plain, calm, specific. "Phone detected on CCTV — check camera 1"
  beats "ALERT!!!". No emoji in the faculty UI; icons are SVG.
- Destructive/irreversible actions confirm first and, where they affect
  a student, require a reason that lands in the audit log.
