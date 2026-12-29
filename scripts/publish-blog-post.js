#!/usr/bin/env node
// Publishes one blog post to the live site through the admin API (POST /api/blog),
// the same path the admin panel uses. Posts are stored in the blog_posts table,
// so they go live at once without a deploy and appear in /sitemap.xml.
//
// Usage:
//   node scripts/publish-blog-post.js <post.json> --check   # SEO checks only, publishes nothing
//   node scripts/publish-blog-post.js <post.json>           # checks, then publishes
//   node scripts/publish-blog-post.js <post.json> --update  # checks, then updates the live post
//                                                           # with the same title (keeps its date)
//
// post.json: { "title", "summary", "content" (HTML), "image" (site path, optional),
//              "focusKeyword" (used for checks only) }
//
// Admin credentials are read from .blog-publisher.env (gitignored), never from the post:
//   BLOG_PUBLISHER_USERNAME=admin
//   BLOG_PUBLISHER_PASSWORD=...
//   BLOG_PUBLISHER_SITE=https://www.adriacrossedit.com   (optional)

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const TITLE_SUFFIX = ' | Adria Cross';

function loadEnv() {
    const file = path.join(ROOT, '.blog-publisher.env');
    const env = {};
    if (fs.existsSync(file)) {
        for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
            const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
            if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
        }
    }
    return { ...env, ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('BLOG_PUBLISHER_'))) };
}

const slugify = (title) => title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '').slice(0, 100).replace(/-$/, '');
const stripTags = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim();

function seoCheck(post) {
    const errors = [];
    const warnings = [];
    const { title = '', summary = '', content = '', image = '', focusKeyword = '' } = post;
    const text = stripTags(content);
    const words = text.split(' ').filter(Boolean).length;
    const kw = focusKeyword.toLowerCase().trim();

    const fullTitle = title.length + TITLE_SUFFIX.length;
    if (title.length < 20 || fullTitle > 65) errors.push(`title is ${title.length} chars; keep it 20-${65 - TITLE_SUFFIX.length} so "<title> | Adria Cross" stays under 65`);
    if (summary.length < 120 || summary.length > 160) errors.push(`summary (meta description) is ${summary.length} chars; need 120-160`);
    if (words < 900) errors.push(`body is ${words} words; need at least 900`);
    if (words > 2200) warnings.push(`body is ${words} words; over 2200 is long for this blog`);
    if (/<h1[\s>]/i.test(content)) errors.push('content has an <h1>; the page already renders the title as the only h1');
    const h2s = (content.match(/<h2[\s>]/gi) || []).length;
    if (h2s < 3) errors.push(`content has ${h2s} <h2> headings; need at least 3`);
    if (/<script|<iframe|<style|on\w+\s*=/i.test(content)) errors.push('content has script, iframe, style or inline event handlers');
    if (!/href="\/(services|closet-edit)\.html/.test(content)) errors.push('content needs an internal link to /services.html or /closet-edit.html');
    // The Closet Edit has its own page: a link whose text names it must point there.
    (content.match(/<a\b[^>]*href="\/services\.html[^"]*"[^>]*>[\s\S]*?<\/a>/gi) || []).forEach((a) => {
        if (/closet edit/i.test(stripTags(a))) errors.push(`The Closet Edit should link to /closet-edit.html, not /services.html: ${stripTags(a)}`);
    });
    if (!/href="\/contact\.html#calendar-section"/.test(content)) errors.push('content needs a booking call to action linking to /contact.html#calendar-section');
    if (!/href="\/blog\/[a-z0-9-]+\.html"/.test(content)) warnings.push('no link to another blog post');
    (content.match(/<img\b[^>]*>/gi) || []).forEach((img) => {
        if (!/\balt="[^"]{5,}"/.test(img)) errors.push(`image without descriptive alt text: ${img.slice(0, 80)}`);
    });
    if (image) {
        if (!image.startsWith('/')) errors.push('image must be a site path such as /images/photos/og-home.jpg');
        else if (!fs.existsSync(path.join(ROOT, image))) errors.push(`image ${image} does not exist in the repo`);
    }
    if (!kw) {
        errors.push('focusKeyword is missing');
    } else {
        if (!title.toLowerCase().includes(kw)) warnings.push(`focus keyword "${kw}" is not in the title`);
        if (!summary.toLowerCase().includes(kw)) warnings.push(`focus keyword "${kw}" is not in the summary`);
        const firstPara = stripTags((content.match(/<p[\s>][\s\S]*?<\/p>/i) || [''])[0]).toLowerCase();
        if (!firstPara.includes(kw)) warnings.push(`focus keyword "${kw}" is not in the first paragraph`);
        const count = text.toLowerCase().split(kw).length - 1;
        const density = (count * kw.split(' ').length) / Math.max(words, 1);
        if (density > 0.025) errors.push(`focus keyword appears ${count} times (${(density * 100).toFixed(1)}%); that reads as keyword stuffing, keep it under 2.5%`);
    }
    const slug = slugify(title);
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) errors.push('title does not make a valid slug');
    return { errors, warnings, words, slug };
}

async function publish(post, env, update = false) {
    const site = (env.BLOG_PUBLISHER_SITE || 'https://www.adriacrossedit.com').replace(/\/$/, '');
    if (!env.BLOG_PUBLISHER_USERNAME || !env.BLOG_PUBLISHER_PASSWORD) {
        throw new Error('Missing BLOG_PUBLISHER_USERNAME or BLOG_PUBLISHER_PASSWORD in .blog-publisher.env');
    }

    const existing = await (await fetch(`${site}/api/blog/public`)).json();
    const slug = slugify(post.title);
    const isLive = existing.some((p) => p.slug === slug);
    if (update && !isLive) throw new Error(`No live post with slug "${slug}" to update (the title must stay the same)`);
    if (!update && isLive) throw new Error(`A post with slug "${slug}" is already live; use --update to change it`);

    const login = await fetch(`${site}/api/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: env.BLOG_PUBLISHER_USERNAME, password: env.BLOG_PUBLISHER_PASSWORD })
    });
    if (!login.ok) throw new Error(`Login failed (${login.status}): ${(await login.text()).slice(0, 200)}`);
    const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    if (!cookie) throw new Error('Login returned no session cookie');

    // POST creates a post; PUT /api/blog/<slug> edits one and keeps its original publish date.
    const res = await fetch(update ? `${site}/api/blog/${slug}` : `${site}/api/blog`, {
        method: update ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ title: post.title, summary: post.summary, content: post.content, image: post.image || '' })
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`${update ? 'Update' : 'Publish'} failed (${res.status}): ${body.error || 'unknown error'}`);
    if (update) body.url = `/blog/${slug}.html`;

    await fetch(`${site}/api/logout`, { method: 'POST', headers: { Cookie: cookie } }).catch(() => {});

    const url = `${site}${body.url}`;
    const live = await fetch(url);
    const html = await live.text();
    if (!live.ok || !html.includes('<h1>')) throw new Error(`Published, but ${url} returned ${live.status}`);
    const sitemap = await (await fetch(`${site}/sitemap.xml`)).text();
    return { url, inSitemap: sitemap.includes(body.url) };
}

async function main() {
    const [file, flag] = process.argv.slice(2);
    if (!file) {
        console.error('Usage: node scripts/publish-blog-post.js <post.json> [--check | --update]');
        process.exit(2);
    }
    const post = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8'));
    const { errors, warnings, words, slug } = seoCheck(post);
    console.log(`Slug: ${slug}  Words: ${words}`);
    warnings.forEach((w) => console.log(`WARN  ${w}`));
    errors.forEach((e) => console.log(`FAIL  ${e}`));
    if (errors.length) {
        console.log(`\n${errors.length} check(s) failed. Nothing was published.`);
        process.exit(1);
    }
    console.log('All SEO checks passed.');
    if (flag === '--check') return;
    if (flag && flag !== '--update') throw new Error(`Unknown option ${flag}`);

    const { url, inSitemap } = await publish(post, loadEnv(), flag === '--update');
    console.log(`${flag === '--update' ? 'UPDATED' : 'PUBLISHED'} ${url}`);
    console.log(inSitemap ? 'Listed in /sitemap.xml' : 'WARN  not found in /sitemap.xml');
}

main().catch((err) => {
    console.error(`ERROR ${err.message}`);
    process.exit(1);
});
