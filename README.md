# Spot the Merlion 🦁🐟

**Where got Merlion?** Snap any photo — the app turns it into a cartoon and hides a little Merlion somewhere inside. Share the link and see who spots it fastest.

Built in 90 minutes for **Supabase Builder Day Singapore** (10 Dec 2026).

## How it works

1. **Hide** — take or upload a photo. The server picks a random hiding spot; the browser paints the Merlion in, tints it to match the surroundings, then runs a cartoon filter over the whole image so it blends in.
2. **Share** — publish to get a link + QR code.
3. **Find** — friends tap where they think it is. Wrong taps cost +2s. Hits go straight onto the leaderboard, and everyone watching gets a live "⚡ someone just spotted it" toast.

## Zero AI tokens

The cartoon effect is a hand-written Canvas filter (box blur → saturation boost → posterize → Sobel ink outlines). No image API, no keys, no cost — and **your original photo never leaves your device**; only the cartoon is uploaded.

## Supabase

| Feature | Used for |
|---|---|
| Postgres + RLS | puzzles, finds, leaderboard |
| RPC (security definer) | `create_puzzle` picks the spot server-side, `guess` judges taps in the database, `mark_ready` publishes |
| Storage | public bucket of cartoon JPEGs; upload policy only allows images for unpublished puzzles |
| Realtime | live find notifications on each puzzle |

**Anti-cheat:** Merlion coordinates live in `puzzle_secrets`, which has RLS enabled and no policies — the browser never receives them. You can't read the answer from the network tab.

Schema: [`supabase/schema.sql`](supabase/schema.sql)

## Run locally

It's a static site with no build step:

```bash
npx serve .
```

Point `config.js` at your own Supabase project and run `supabase/schema.sql` in its SQL editor.
