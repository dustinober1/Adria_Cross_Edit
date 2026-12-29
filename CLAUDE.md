# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Static, SEO-first marketing and blog site for Adria Cross Edit (personal styling business). Next.js App Router + React 19 + TypeScript, exported as plain HTML (`output: "export"`, `trailingSlash: true`) to `out/` and hosted on Vercel. There is **no server runtime**: no API routes, database, auth, or payments. The old Express/DB app was removed — booking goes to an external Google Calendar link (`site.bookingUrl`) and contact/intake flows are `mailto:` links. Don't reintroduce server-only features (API routes, server actions, middleware, `next/image` optimization); they break static export.

## Commands

```bash
npm run dev          # dev server on http://localhost:3000
npm run lint         # eslint (next core-web-vitals + typescript configs)
npm run typecheck    # tsc --noEmit
npm test             # vitest run (all tests)
npx vitest run src/lib/blog.test.ts      # single test file
npx vitest run -t "loads posts"          # single test by name
npm run build        # full pipeline, see below
npm run seo:audit    # re-run SEO check against existing out/
npm run preview      # serve out/ locally
```

`npm run build` runs, in order: `prebuild` (validate blog JSON → regenerate `public/search.json`) → lint → typecheck → `next build` → `scripts/verify-static-seo.mjs`. Any step failing fails the build, so a page that passes `next build` can still fail on SEO rules.

## Architecture

- **Content lives in `src/lib/*` as typed constants**, not in page components: `site.ts` (name, URL, email, booking URL, GA ID; `absoluteUrl()`), `services.ts`, `engagement.ts` (trust signals, process steps, CTAs), `faqs.ts`, `navigation.ts`. Pages in `src/app/*/page.tsx` compose these. Edit copy here first.
- **Every page's metadata goes through `createMetadata()` in `src/lib/seo.ts`**, which sets canonical, robots, OpenGraph and Twitter tags from a single `{title, description, path}`. Pass `path` with a trailing slash (e.g. `/services/`). Structured data is emitted via `components/JsonLd.tsx`.
- **Blog**: one JSON file per post in `src/app/blog/content/*.json` (fields: `slug, title, description, publishedAt, updatedAt, author, image, imageAlt, tags[], body`). `body` is Markdown rendered by `components/Markdown.tsx` (react-markdown + remark-gfm). `src/lib/blog.ts` reads them from disk at build time; `blog/[slug]/page.tsx` uses `generateStaticParams` with `dynamicParams = false`. Adding a post = adding a JSON file; sitemap and search index pick it up automatically. Post images go in `public/images` or `public/uploads/blog`.
- **Styling**: Tailwind 4 is imported in `src/app/globals.css`, but the site mainly uses semantic CSS classes defined there (`page-hero`, `eyebrow`, `button`, `button ghost`, `button-row`, …) plus CSS custom properties for the palette and fonts (Cormorant Garamond display, Montserrat body via `next/font`). Follow the existing classes rather than inlining utility soup.
- **Redirects and headers** live in `vercel.json` (legacy `*.html` URLs from the old site → new trailing-slash routes). Keep them when renaming routes.

## Build-time validation rules (enforced, will fail the build)

From `scripts/validate-blog-content.mjs`:
- All blog string fields non-empty, `tags` non-empty, slug matches `^[a-z0-9-]+$` and is unique.
- Blog `description` is 70–170 characters.

From `scripts/verify-static-seo.mjs` (runs on every exported HTML file):
- `<title>` 20–75 characters; meta description 70–170 characters.
- Canonical must start with `https://www.adriacrossedit.com/` (so don't override `NEXT_PUBLIC_SITE_URL` for a production build).
- Exactly one `<h1>` per page.
- No `/api/` references anywhere in the HTML.
- `noindex` only allowed on 404 pages and `/contact/intake/`. Adding another noindex page requires updating the allowlist in that script.

## Tests

Vitest with no config file, so the `@/` path alias is **not** resolved in tests — test files in `src/lib/` import with relative paths (`./blog`). Tests cover blog parsing/content and the engagement content shape.

## Environment

Optional `.env` overrides (see `.env.example`): `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_GA_MEASUREMENT_ID`. Both have production defaults in `src/lib/site.ts`.

## Repo clutter

Root-level `*.png` screenshots, `*.log` files, `cookies.txt`, `todo.md`, `init.sh`, `plans/`, and `.claude/orchestrator/` are leftovers from the previous full-stack app and orchestration sessions — they don't describe the current static site. Current planning docs are in `docs/superpowers/plans/`.
