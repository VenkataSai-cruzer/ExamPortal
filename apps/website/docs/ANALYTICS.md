# Analytics (optional, privacy-friendly)

Disabled by default. To enable Plausible/Umami-style cookieless analytics on
this public download website:

```
VITE_ANALYTICS_SRC=https://plausible.io/js/script.js
VITE_ANALYTICS_DOMAIN=your-domain.example
```

Rebuild/redeploy after setting. Before enabling in production, name the
provider in `/privacy` and `/cookies` (a note is already present there).
Do not use Google Analytics / ad trackers — they would break the
essential-cookies-only promise and require a consent toggle.
