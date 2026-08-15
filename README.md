# PickleGen

Weekly matchup generator for the Wisconsin Pickleball Club. Admins sign in with a
shared login, keep the club roster ranked, tick off who showed up, set the rounds,
and get matchups they can read courtside on a phone. Monospace type, white, and a
pickleball-neon accent used only as a fill behind near-black text.

**No third-party APIs and no API keys.** Everything runs on your own server, so
the only recurring cost is hosting.

---

## Setup

```bash
npm install
cp .env.example .env
npm run hash-password          # prints the ADMIN_PASSWORD_HASH line for .env
```

Fill in `.env`:

| Variable | What it's for |
|---|---|
| `ADMIN_USERNAME` | The username all admins share. |
| `ADMIN_PASSWORD_HASH` | Output of `npm run hash-password`. The plain password is never stored. |
| `SESSION_SECRET` | Signs the session cookie. `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |
| `DATABASE_PATH` | Local only — where the SQLite file lives. Ignored when `DATABASE_URL` is set. |
| `DATABASE_URL` | Hosted only — a Turso `libsql://…` URL. Omit for local development. |
| `DATABASE_AUTH_TOKEN` | Hosted only — the Turso token that goes with `DATABASE_URL`. |

Then:

```bash
npm run dev        # Vite on :5173 proxying the API to :3000
npm test           # pairing engine tests
npm run build && npm start   # production: one process serving API + frontend
```

---

## Using it

**Club Roster tab** — two independently ranked lists, women and men, each
starting at 1 for the strongest player. Add members, then drag a row (or use the
arrows on touch) to reorder within a list. Ordering saves automatically.

**Matchups tab** — a builder on the left, results on the right:

1. **Courts available** — how many courts you have tonight.
2. **Who's at practice** — tick the players who showed up.
3. **Preset matchups** *(optional)* — set an exact match: who partners whom and
   who they play (`A & B vs C & D`), then tick which rounds it runs — they need
   not be consecutive. Everyone else is matched around them.
4. **Rounds** — add a round at a time, each set to gendered or mixed, ranked or
   unranked.
5. **Generate matchups** — results appear on the right. Regenerate reshuffles
   within the same setup; Save keeps it in History; Print gives a clean sheet.

**History tab** — every saved session, with the players and rounds exactly as
they were on the night.

---

## How it works

```
Roster (SQLite) ──┐
                  ├──► builder form ──► plan {courts, rounds[], lockedGroups[]}
who's here ───────┘                              │
                                                 ▼
                                          pairing engine ──► matchups ──► saved session
```

### Layout

```
server/
  index.js            Fastify app, auth routes, static frontend
  auth.js             scrypt password check, signed httpOnly session cookie
  db.js               SQLite schema + roster/session queries
  routes/
    roster.js         roster CRUD + drag-and-drop reorder
    sessions.js       run the engine, save/list/fetch past sessions
  engine/
    pairing.js        the matchup algorithm  (pure, no I/O)
    rng.js            seeded PRNG
    pairing.test.js   25 tests
web/                  React frontend (Vite)
```

---

## The pairing engine

`server/engine/pairing.js` is a pure module — no database, no UI, no network. It
takes a plan plus the present players and returns the rounds.

**One cost function, not a branch per mode.** Each constraint is a weighted term
in `WEIGHTS`, and a seeded hill-climb searches for a low-cost assignment. A round
that is gendered *and* ranked *and* avoiding repeats just has three active terms;
there is no separate code path per combination. Retuning priorities means changing
a number, not restructuring logic.

| Term | Active when |
|---|---|
| `gender` | gendered rounds (whole court one gender) and mixed rounds (each team 1M+1F) |
| `repeatPartner` / `repeatOpponent` | always — accumulated across rounds |
| `rankSpread` | ranked rounds — pulls similar ranks onto the same court |
| `teamImbalance` | ranked rounds — balances the two teams on a court |

Two rules are **hard**, enforced outside the cost function because a soft penalty
could be outweighed:

- **Sit-out fairness.** Players are bucketed by how many times they've sat this
  session; a bucket is fully exhausted before the next is touched. Nobody sits
  twice until everyone present has sat once.
- **Preset matchups.** Preset players are frozen into their slots before the
  search starts, so it cannot move them, and they can never be chosen to sit out.
  A preset names both sides, so both pairs are registered as team locks — that
  leaves exactly one legal way to split the court, the one the admin asked for.

**Ranked rounds** satisfy "similar-rank teammates" and "balanced teams" at two
different levels: the court is filled with four closely-ranked players, then split
1&4 vs 2&3 *within* that court. Both hold at once.

**Doubles only.** Court count is capped at `floor(players / 4)`, so leftover
players sit out rather than forming a singles or 2v1 match.

**Reproducibility.** Everything runs off a seed. "Regenerate" is a new seed; the
seed is saved with the session, so any past week can be reproduced exactly.

**Notes, not silent failure.** When constraints can't all be met — 9 women and 7
men across 4 gendered courts, say — the engine reports it in `diagnostics.notes`
rather than quietly producing an odd court the admin has to reverse-engineer.
Notes name the rounds they apply to and identical problems are merged into one
line (`rounds 1, 2 and 3 — court 4 couldn't be all one gender`). Courts are
ordered so any court that can't meet the gender rule lands last, which keeps that
note stable across rounds. Using fewer courts than are available is normal and is
not reported.

---

## Notes on choices

**Persistence — SQLite, local file or Turso.** One `@libsql/client` talks to both:
a plain file (`file:./data/picklegen.db`) in development, and a hosted Turso
database in production. Same SQL, same code path, so there is no gap between what
you test locally and what runs deployed. At a few dozen writes a week nothing here
is under pressure.

Turso exists because free hosts give you an ephemeral filesystem — a SQLite file
on the box is wiped on every restart and redeploy, which would silently lose the
roster. Moving just the database off the instance keeps the whole thing free.

**Auth.** The password hash lives in an env var, not the database — so there's no
user table, no reset flow, no admin UI to build. The session is a signed `httpOnly`
cookie rather than a localStorage token, and login is rate-limited to 10 attempts
per 5 minutes.

**Rank storage.** Men and women are ranked **separately**, each list a contiguous
`1..N` rewritten in a single transaction on reorder. `normalizeRanks()` runs at
startup so any database written before the split comes up consistent. The UI
applies drags optimistically and reverts if the save fails.

In a *gendered* ranked round every player on a court shares a gender, so ranks
compare directly. In a *mixed* ranked round the engine treats the two lists as
parallel — the 3rd-best woman pairs like the 3rd-best man. That's the intuitive
reading, and it's exact when the lists are similar lengths; if they ever diverge
sharply, normalizing each rank to a percentile within its list is a one-line
change in `pairing.js`.

**Removed members are soft-deleted**, and each saved session embeds its own player
list — so a session from months ago still renders correctly after someone leaves
the club or gets re-ranked.

---

## Verified

`npm test` covers 25 cases: court capacity and doubles-only, sit-out fairness
across 7 rounds, single-gender courts (and correct reporting when the gender split
makes them impossible), mixed-team composition, rank grouping and team balance,
repeat-partner avoidance, preset matchups active in the right rounds only, preset
players never sitting out, partnerships rotating within a multi-round preset, two
simultaneous presets, exact-sides fixed matches, presets on non-consecutive
rounds, determinism per seed, and note consolidation (round attribution, merging
across rounds, and staying quiet about unused courts).

The API was smoke-tested end to end: auth gating, roster CRUD, reorder (including
rejection of a malformed order), generation, saving, and history round-trip.

---

## Deploying

The server serves the built frontend from the same origin, so there's one process
and no CORS.

```bash
npm run build
NODE_ENV=production npm start
```

### Render + Turso (free)

1. **Create the database.** Sign up at [turso.tech](https://turso.tech) (no card),
   create a database, and copy its `libsql://…` URL and an auth token.
2. **Hash the admin password** locally: `npm run hash-password`.
3. **Deploy.** In Render: *New → Blueprint*, point it at this repo. `render.yaml`
   creates the service; fill in `ADMIN_USERNAME`, `ADMIN_PASSWORD_HASH`,
   `DATABASE_URL` and `DATABASE_AUTH_TOKEN` in the dashboard. `SESSION_SECRET` is
   generated for you.

The schema is created automatically on first boot.

**Free-instance tradeoff:** Render sleeps a free service after 15 minutes idle, so
the first request afterwards takes about a minute to wake. Fine for weekly club
use; tell whoever is testing, or they'll assume it's broken. A paid instance type
removes the sleep — the database setup is unchanged either way.
