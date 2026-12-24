# Professional website checklist (19 items)

| # | Item | Status |
|---|------|--------|
| 1 | Custom 404 page | Done — `src/pages/NotFound.tsx` |
| 2 | CTA above the fold | Existed — hero Download + Faculty Gmail login |
| 3 | Meta title per page | Done — `usePageMeta` + route map in `App.tsx` |
| 4 | Meta description per page | Done — same |
| 5 | Open Graph image | Done — `public/og-image.png` (+ `.svg` source) |
| 6 | Favicon set | Done — svg, 16/32 png, apple-touch, 192/512, manifest |
| 7 | robots.txt | Done — all public pages allowed (download-only site, no private routes) |
| 8 | sitemap.xml | Done — placeholder domain, replace before launch |
| 9 | Alt text on every image | Done — no `<img>` in app; webcam preview has aria-label; CSS `img` responsive guard |
| 10 | Mobile breakpoints | Done — 768px / 420px in `index.css` |
| 11 | Sticky mobile CTA | Done — landing only, hidden on exam pages |
| 12 | Loading states | Done — skeletons/spinner (`components/Loading.tsx`), downloads + dashboard wired |
| 13 | Form error states | Done — inline errors + aria-invalid/describedby on contact form |
| 14 | Thank-you page | Done — `/thank-you` (`?for=exam` variant) |
| 15 | Privacy policy page | Existed |
| 16 | Terms page | Existed |
| 17 | Cookie banner | Existed |
| 18 | Analytics installed | Hook installed, disabled by default — set `VITE_ANALYTICS_SRC` (docs/ANALYTICS.md) |
| 19 | Real contact address | Placeholder — `/contact` page ready; owner fills email/address in `LegalLayout.tsx` + Contact page |
