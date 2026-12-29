# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

The live site for Adria Cross Edit (personal styling business), https://www.adriacrossedit.com. It is an Express 5 app (CommonJS, Node 20) with hand-written HTML pages, vanilla JS and PostgreSQL, run as a Docker service on Render. There is no frontend framework or bundler.

It covers the marketing pages, blog, appointment booking, color analysis intake form, Clothing Matcher, client accounts and the admin panel.

## Branches and deploys

- `dev`: do all work here.
- `deploy`: what Render runs. Update it from `dev` when a change is ready to release.
- `main`: **not the live site.** It holds an unlaunched static Next.js rewrite. Never deploy it to the Render service, merge it into `dev` or `deploy`, or use its files as a guide to this code.

Render auto-deploy is off, so pushing `deploy` releases nothing until someone starts a deploy. Commit, push or deploy only when asked. The GitHub repo is public: never commit secrets or client data.

## Commands

```bash
npm install
npm start             # node server.js, http://localhost:3000 (needs PostgreSQL)
npm run check-links   # checks links and files referenced by a fixed list of pages
TEST_DATABASE_URL=postgresql://user@localhost:5432/adria_test npm test
TEST_DATABASE_URL=... npx jest -t "health check"   # one test by name
node --check server.js   # quick syntax check
```

- **`npm test` drops every table in `TEST_DATABASE_URL`.** Only point it at a throwaway database, never at `DATABASE_URL`.
- Without `TEST_DATABASE_URL` the API tests are skipped, so a passing run proves nothing.
- There is no lint, typecheck or build step.
- For layout-only changes without a database, `python3 -m http.server --bind 127.0.0.1` serves the static pages. API calls and database blog posts won't work there.

## Architecture

- **`server.js`** holds almost everything: config, email, booking, intake, clothing matcher, blog, Square, static files and error handling. Google sign-in and auth status are in `routes/auth.js`, auth checks in `middleware/auth.js`, Passport setup in `config/passport.js`, and email list signup in `config/flodesk.js`.
- **Static files** are served from the repo root through an allowlist (`PUBLIC_DIRS`, `PUBLIC_ROOT_FILES`, `PUBLIC_EXTENSIONS`). A new public folder or file type returns 404 until it is added there. Keep server code, docs and config out of it.
- **Database**: plain SQL through `pg` with `$1` parameters. `migrations/*.sql` run once each, in filename order, at startup; a failure stops the server. Add a new numbered file rather than editing one that has already run.
- **Uploads** are stored in PostgreSQL, because Render's disk is wiped on every deploy. Don't write user files to disk.
- **Admin routes** use `requireAdmin`; signed-in routes use `isAuthenticated`. Validate request bodies with Joi, and pass user text through `escapeHtml` before putting it in HTML or email.
- **Booking**: only dates Adria opens in the admin calendar (`availability_overrides`) can be booked, and never today or earlier.
- **Payments**: public bookings use Stripe payment links written into the pages. Square is only for admin invoices and payment links, and is off without its env vars.
- **Email list**: Flodesk, through the free guide page, the popup (`js/flodesk-popup.js`) and opt-in checkboxes. A Flodesk failure must never block a booking or intake.
- **Security headers**: Helmet's content security policy in `server.js` blocks new third-party scripts, frames and images until their domains are added.

## Pages, CSS and JS

- Pages are root `*.html` files. **Nav, footer and `<head>` tags are copied into each page**, so a shared change means editing every page, plus `clothing-matcher/index.html`, `blog/*.html` and the `renderBlogPost` template in `server.js`.
- Pages load `css/landing.min.css` and `js/main.min.js`. Despite the names, these are currently exact copies of `landing.css` and `main.js`: make every edit in both. `build.sh` would replace them with truly minified versions.
- **CSS and JS are cached for a year.** After changing one, bump its `?v=N` everywhere it is used: HTML pages, `server.js` and `sw.js`.
- `sw.js` caches static files first. When its asset list changes, bump `CACHE_NAME` as well.
- Images are cached for 30 days and by the service worker, so give a replacement image a new filename.
- When adding a page, also add it to `sitemap.xml`, `search.json` and the list in `scripts/link-checker.js`. Give it a title, meta description, canonical URL and Open Graph tags like the other pages.
- Prices and service details repeat across `index.html`, `services.html`, `closet-edit.html`, `more-information.html`, `contact.html` and structured data. Search for the old value and change them all.

### Photos

Adria's current photos are in `images/photos/`: cropped WebP files for pages and 1200x630 `og-*.jpg` files for share previews. Published blog posts still use `images/adria-extra-new.jpg` and `images/adria-services-new.jpg` for previews, so don't delete or rename them.

## Blog

Posts come from two places:

- **Database** (`blog_posts` table): all new posts. They are created in the admin panel or with `scripts/publish-blog-post.js`, and go live at once without a deploy.
- **`blog/*.html`**: four original posts committed as files. A database row with the same slug replaces or hides the file.

`/blog.html`, `/search.json` and `/sitemap.xml` add the database posts to the committed files on each request, so don't add those posts to the files by hand. Keep the `<!-- Blog Article Summaries -->` comment in `blog.html`: it marks where they are inserted.

A scheduled task writes and publishes one post a day by following `docs/daily-blog-guide.md`. Change topics, tone, images or review rules there. `scripts/commit-blog-post.sh` then saves the post's JSON from `blog-posts-archive/` to both `dev` and `deploy`. Those files are a backup; editing one does not change the live post.

## Environment

`.env.example` lists every variable.

- `DATABASE_URL` is always required. Set `DATABASE_SSL=false` for a local database without SSL.
- In production the server also refuses to start without `SESSION_SECRET` and a strong `ADMIN_PASSWORD`. The admin login is reset to `ADMIN_PASSWORD` at every start.
- Email, Google sign-in, Flodesk and Square are optional; each is off when its variables are missing.
- `.blog-publisher.env` (gitignored) holds the blog publishing login. Never read it out or commit it.

## Outdated files

Don't rely on these; they describe earlier versions or old work sessions: `README.md`, `README_APPOINTMENTS.md`, `GEMINI.md`, `plans/`, `docs/superpowers/plans/`, `todo.md`, `claude-progress.txt`, `ctx_config.json`, `init.sh` and the root `*.png` screenshots.
