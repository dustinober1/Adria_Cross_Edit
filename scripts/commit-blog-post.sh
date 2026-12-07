#!/usr/bin/env bash
# Commits one published blog post's archive JSON and pushes it to both dev and deploy.
#
# Usage: scripts/commit-blog-post.sh blog-posts-archive/YYYY-MM-DD-<slug>.json
#
# - Commits only that file on dev, leaving any other local changes untouched.
# - Pushes dev, then brings deploy up to date: a fast-forward when deploy is
#   already behind dev, otherwise the post commit is cherry-picked onto deploy in
#   a temporary worktree, so unreleased dev work never reaches deploy.
# - Render auto-deploy is off for deploy, so this does not redeploy the site
#   (posts live in the database and are already published).
set -euo pipefail

FILE="${1:?Usage: scripts/commit-blog-post.sh blog-posts-archive/<file>.json}"
cd "$(dirname "$0")/.."

case "$FILE" in
    blog-posts-archive/*.json) ;;
    *) echo "ERROR only files in blog-posts-archive/ can be committed by this script" >&2; exit 1 ;;
esac
[ -f "$FILE" ] || { echo "ERROR $FILE not found" >&2; exit 1; }

BRANCH="$(git rev-parse --abbrev-ref HEAD)"
[ "$BRANCH" = "dev" ] || { echo "ERROR checkout is on '$BRANCH', expected dev" >&2; exit 1; }

# This repo pushes with the dustinober1 account; the default gh account gets 403.
export GH_TOKEN="$(gh auth token --user dustinober1)"

git fetch -q origin dev deploy
if ! git merge-base --is-ancestor origin/dev HEAD; then
    echo "ERROR local dev is behind origin/dev; pull it before committing" >&2
    exit 1
fi

TITLE="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).title)' "$FILE")"
git add -- "$FILE"
if git diff --cached --quiet -- "$FILE"; then
    echo "Nothing to commit for $FILE"
else
    git commit -q -m "Add blog post: $TITLE" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- "$FILE"
fi
POST_COMMIT="$(git log -1 --format=%H -- "$FILE")"

git push -q origin dev
echo "Pushed dev ($(git rev-parse --short HEAD))"

if git merge-base --is-ancestor "$POST_COMMIT" origin/deploy; then
    echo "deploy already has this post"
elif git merge-base --is-ancestor origin/deploy "$POST_COMMIT" && \
     [ -z "$(git diff --name-only origin/deploy "$POST_COMMIT" -- . ':(exclude)blog-posts-archive')" ]; then
    # deploy is behind and the only differences are archived posts: fast-forward.
    git push -q origin "$POST_COMMIT:refs/heads/deploy"
    echo "Fast-forwarded deploy to $(git rev-parse --short "$POST_COMMIT")"
else
    TMP="$(mktemp -d)"
    trap 'git worktree remove --force "$TMP" >/dev/null 2>&1 || true' EXIT
    git worktree add -q --detach "$TMP" origin/deploy
    git -C "$TMP" cherry-pick -x "$POST_COMMIT" >/dev/null
    git -C "$TMP" push -q origin HEAD:refs/heads/deploy
    echo "Cherry-picked post onto deploy ($(git -C "$TMP" rev-parse --short HEAD))"
fi
git fetch -q origin deploy
git branch -f deploy origin/deploy >/dev/null 2>&1 || true
echo "DONE $FILE is on dev and deploy"
