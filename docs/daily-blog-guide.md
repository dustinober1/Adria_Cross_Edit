# Daily blog post: how to write and publish one

This is the brief for the 9am scheduled task that writes one blog post a day for
www.adriacrossedit.com. Edit this file to change topics, tone or rules; the task
reads it fresh every run.

## The business

Adria Cross Edit is Adria Cross's personal styling business: wardrobe edits, closet
audits, personal shopping, capsule wardrobes, color and style guidance, and styling
consultations. Readers are mostly women who want to dress with more confidence and
less effort and who may book a consultation. Posts are signed "By Adria Cross" and
written in her voice: warm, practical, encouraging, a stylist talking to a client.
First person ("I", "my clients") is fine. No hype, no shaming, no fake statistics.

## 1. Pick today's topic

1. Get the live post list: `curl -s https://www.adriacrossedit.com/api/blog/public`
   and read `blog-posts-archive/` so you never repeat a topic or a title angle.
2. Pick one search query a real person types, with clear intent, that a personal
   stylist is well placed to answer. Prefer specific long-tail queries
   ("what to wear to a winter wedding as a guest", "how to dress for a job interview
   over 40", "how to do a closet audit") over broad ones ("fashion tips").
3. Rotate through these pillars so the blog stays varied:
   - Wardrobe building (capsule wardrobes, essentials, closet audits, decluttering)
   - Dressing for occasions (work, interviews, weddings, travel, holidays, dates)
   - Color and fit (color seasons, body shape, proportions, tailoring)
   - Shopping smarter (budgets, quality, secondhand, what to skip)
   - Seasonal styling (tie to today's date: the current or coming season and holidays)
   - Confidence and life stages (new job, postpartum, after 40/50, returning to office)
4. That query is the `focusKeyword` (2-5 words, lower case).

## 2. Write the post (SEO rules)

- **Title**: 20-50 characters, contains the focus keyword near the start, reads like
  a headline a person would click. No clickbait, no ALL CAPS, no year unless the
  post is about that year. The site adds " | Adria Cross".
- **Summary** (meta description): 120-160 characters, contains the focus keyword,
  says what the reader gets. Shown in Google results and on the blog index.
- **Body**: 1,000-1,600 words of HTML (not Markdown).
  - First paragraph names the problem and uses the focus keyword naturally.
  - 4-7 `<h2>` sections (use `<h3>` inside them if needed). Never an `<h1>`.
  - Short paragraphs, `<ul>`/`<ol>` lists for steps and checklists,
    `<strong>` for key takeaways.
  - Answer the query fully and concretely: specific pieces, colors, fits, examples.
    This is what makes the post useful (and ranks); generic filler does not.
  - Include one short "Quick answer" or checklist near the top for featured snippets.
  - Use the keyword and close variations naturally; never stuff it.
  - Link to **1-2 related blog posts** (`/blog/<slug>.html`) when one fits.
  - Link to one service page once, in context:
    - When the post mentions **The Closet Edit**, link that mention to
      **/closet-edit.html** (its own page), not /services.html.
    - For any other service, or services in general, link to **/services.html**.
  - End with an `<h2>` call to action section that links to
    `<a href="/contact.html#calendar-section">` to book a consultation.
  - Allowed tags: p, h2, h3, ul, ol, li, strong, em, a, img, blockquote.
    No scripts, iframes, styles or inline event handlers.
- **Image**: set `image` (the social sharing picture) to the photo of Adria that best
  fits the topic. Check the last few files in `blog-posts-archive/` and don't repeat
  the previous post's image.
  - `/images/photos/og-home.jpg`: laughing between clothes on a rack (closets, wardrobes)
  - `/images/photos/og-closet-edit.jpg`: peeking through the rack (outfits, closet edits)
  - `/images/photos/og-services.jpg`: on a couch by a rack, shoes and bags (shopping, accessories)
  - `/images/photos/og-blog.jpg`: checking her outfit in a mirror (fit, style, getting dressed)
  - `/images/photos/og-about.jpg`: smiling in a white tee and black dress (basics, neutrals)
  - `/images/photos/og-contact.jpg`: denim jacket on a yellow backdrop (color, denim, casual)

  Use a stock image only when none of these fit: `/images/color-trends-2025.jpg`
  (color swatches), `/images/mixing-patterns.jpg` (patterns, menswear),
  `/images/capsule-wardrobe.jpg` (capsule closet), `/images/stylist-info.jpg`
  (jewelry and bags) or `/images/style-blog.jpg` (dark walk-in closet).
- **Photo in the body** (optional, at most one): place it where it supports the text,
  with descriptive alt text and `width` and `height`. Never say or imply that a photo
  shows a client, or clothes that aren't in it. Good choices from `/images/photos/`:
  - 640x640: `service-color.webp` (yellow top, green pants, denim jacket),
    `service-shopping.webp` (black handbag), `service-overhaul.webp` (rack, shoes, bags),
    `service-event.webp` (denim peplum top over black lace, black jeans)
  - 1200x800: `closet-peek-look.webp` (looking undecided among clothes)
  - 1000x1250: `suitcase-mess.webp` (digging through an overflowing suitcase; packing)
  - 640x800: `strip-lace-denim-walk.webp` (denim top over lace, black jeans, heels),
    `strip-suitcase-peace.webp` (green top, gingham skirt, suitcase; travel)
- **Accuracy**: no invented quotes, studies, statistics, client names, prices or
  brand partnerships. Don't mention specific prices or services that aren't on
  `/services.html`. Details about The Closet Edit must match `/closet-edit.html`.

## 3. Save and check

1. Save the post as `blog-posts-archive/YYYY-MM-DD-<slug>.json` (today's date):
   ```json
   {
     "title": "...",
     "summary": "...",
     "focusKeyword": "...",
     "image": "/images/photos/og-home.jpg",
     "content": "<p>...</p><h2>...</h2>..."
   }
   ```
2. Run the checks: `node scripts/publish-blog-post.js blog-posts-archive/<file>.json --check`
   Fix every FAIL and fix WARNs where you reasonably can, then re-run until it passes.

## 4. Second-agent review (required, before publishing)

Hand the draft to a separate reviewer agent with the Agent tool
(`subagent_type: "general-purpose"`). Give it only the prompt below with the file
path filled in. Don't add your own notes about the post, so its read is independent.

> You are the editor for the Adria Cross Edit blog (www.adriacrossedit.com, a
> personal styling business). Review and correct the draft post at
> `/Users/dustinober/Websites/Adria_Cross_Edit/blog-posts-archive/<file>.json`
> before it goes live. Read `/Users/dustinober/Websites/Adria_Cross_Edit/docs/daily-blog-guide.md`
> first: it has the voice, SEO rules and allowed HTML. Also read
> `/Users/dustinober/Websites/Adria_Cross_Edit/services.html` and
> `/Users/dustinober/Websites/Adria_Cross_Edit/closet-edit.html` so service names and details are right,
> and fetch `https://www.adriacrossedit.com/api/blog/public` so internal links point
> to real posts.
>
> Check and fix, editing the JSON file in place:
> 1. Accuracy: remove or rewrite any invented statistic, study, quote, client story,
>    price, brand claim or service that isn't on services.html. Every mention of
>    The Closet Edit that is linked must link to /closet-edit.html, not /services.html.
>    Fix styling advice that is wrong or could mislead.
> 2. Usefulness: does it fully answer the focus keyword's search intent with
>    concrete, specific advice? Cut filler, repetition and generic sentences;
>    strengthen thin sections.
> 3. Voice: warm, practical, encouraging, Adria speaking to a client. No hype,
>    no shaming, no clichés like "elevate your style game" or "in today's fast-paced world".
> 4. SEO: title and summary are compelling and contain the focus keyword naturally;
>    headings are descriptive; the keyword isn't stuffed; links work and fit.
> 5. Mechanics: spelling, grammar, consistent punctuation, valid HTML using only
>    the allowed tags, every link path exists, valid JSON.
>
> Keep the `focusKeyword` and the overall topic. Don't change the file name.
> When done, run `node /Users/dustinober/Websites/Adria_Cross_Edit/scripts/publish-blog-post.js <file> --check`
> from the project folder and make sure it passes. Don't publish, commit or push.
> Reply with a short list of the changes you made and anything you were unsure of.

After the reviewer finishes, re-run the `--check` command yourself and fix any FAIL.
Include the reviewer's change list in your final report.

## 5. Publish

1. Publish: `node scripts/publish-blog-post.js blog-posts-archive/<file>.json`
   It logs in with the credentials in `.blog-publisher.env`, publishes, then confirms
   the live URL loads and the post is in `/sitemap.xml`.
2. If publishing fails (login error, site down, missing `.blog-publisher.env`),
   don't retry more than once and don't look for other ways in. Leave the JSON in
   `blog-posts-archive/`, skip step 6, and report the error.

## 6. Commit and push to dev and deploy

Only after a successful publish, run:
`scripts/commit-blog-post.sh blog-posts-archive/<file>.json`

It commits only that one file on `dev`, pushes `dev`, then updates `deploy`
(fast-forward if possible, otherwise it cherry-picks just the post commit), so other
local changes and unreleased dev work are never included. Render auto-deploy is off,
so this does not redeploy the site. Never commit other files, force-push, merge
branches or trigger a Render deploy. If the script fails, report its error and stop.

## 7. Report

End with: the live URL, title, focus keyword, word count, the reviewer's changes,
the dev and deploy commit results, and any warnings.
