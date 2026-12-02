# Action Encyclopedia

A public catalogue of action scenes from films, short films and shows, embedded from YouTube and Vimeo. The full plan is in [SPEC.md](SPEC.md); the decisions behind it are on the [wayfinder map](https://github.com/jamiestuntlisting/actionencyclopedia/issues/1).

## What is built

Steps 1 and 2 of the build order in SPEC.md section 15:

- The full database schema (`migrations/0001_init.sql`) and the starting tag menus (`migrations/0002_seed_vocabulary.sql`).
- Sign-in by emailed link and by Google, with sessions.
- The four roles, with an admin screen to grant them.
- Team screens to add a film or show (looked up on Wikidata or entered by hand), add a scene from a YouTube or Vimeo link, and edit a scene.

Not built yet: the screening room, browsing, ratings, the review queue, the daily collector, lists, screenshots, tiers and credits.

## Run it locally

```bash
npm install
cp .dev.vars.example .dev.vars
npm run db:migrate:local
npm run dev
```

With `DEV_LOGIN_LINKS=true` in `.dev.vars`, the sign-in link is shown on the page instead of being emailed. An email listed in `ADMIN_EMAILS` becomes an admin the first time it signs in.

## Check it

```bash
npm test
npm run typecheck
```

## Before deploying

- Create the database with `wrangler d1 create action-encyclopedia` and put its id in `wrangler.jsonc`.
- Set `ADMIN_EMAILS` and `EMAIL_FROM` in `wrangler.jsonc`.
- Add secrets with `wrangler secret put`: `RESEND_API_KEY` for sign-in emails, and `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` for Google sign-in.
- Leave `DEV_LOGIN_LINKS` as `false`.

## Layout

- `src/worker`: the server (Cloudflare Worker, Hono).
- `src/web`: the website (React).
- `migrations`: database changes, applied in order.
- `test`: server tests, run against an in-memory database.
- `prototypes`: throwaway prototypes kept for reference.
