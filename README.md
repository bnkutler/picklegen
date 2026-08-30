# PickleGen

Weekly matchup generator for pickleball clubs. A club registers itself, its admins
sign in with one shared login, keep the club roster ranked, tick off who showed up,
set the rounds, and get matchups they can read courtside on a phone. Monospace
type, white, and a pickleball-neon accent used only as a fill behind near-black
text.

**One deployment, many clubs.** Each club is a tenant: its own rosters, saved
sessions and settings, invisible to every other club. See
[Multi-tenancy](#multi-tenancy).

**No third-party APIs and no API keys.** Everything runs on your own server, so
the only recurring cost is hosting.

---

## Setup

```bash
npm install
cp .env.example .env
```

Fill in `.env`:

| Variable | What it's for |
|---|---|
| `INVITE_CODE` | One shared code that gates club registration. Anyone who has it can register a club; rotate it by editing this value. |
| `SESSION_SECRET` | Signs the session cookie. `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |
| `DATABASE_PATH` | Local only — where the SQLite file lives. Ignored when `DATABASE_URL` is set. |
| `DATABASE_URL` | Hosted only — a Turso `libsql://…` URL. Omit for local development. |
| `DATABASE_AUTH_TOKEN` | Hosted only — the Turso token that goes with `DATABASE_URL`. |

There are no admin credentials in the environment. Each club holds its own login
in the database, created when it registers.

Then:

```bash
npm run dev        # Vite on :5173 proxying the API to :3000
npm test           # pairing engine, multi-tenancy isolation, standings, pdf
npm run build && npm start   # production: one process serving API + frontend
npm run db:check                    # is the configured database reachable?
npm run reset-password -- <user>    # let a locked-out club back in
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
   within the same setup; Save keeps it in History; **Download PDF** gives a clean
   sheet to print or pass around, with the scores on it if the night was scored
   and blanks to fill in if it wasn't.

**History tab** — every saved session, with the players and rounds exactly as
they were on the night.

**Settings tab** — club name, rank strength, score-mode ranking, and the club
password. Changing the password signs every other device out, which is how a club
removes an admin who has left.

Destructive actions (deleting a roster, removing a player, deleting a saved
session, clearing scores) ask first with a small inline confirm in the row itself
— no dialog, no dimmed page.

---

## Multi-tenancy

One deployment serves many clubs, and a club never sees another's data.

- **Registering.** `POST /api/clubs` with the shared `INVITE_CODE` creates the
  club and its login, and signs that browser in. Nothing else is created: a new
  club sees an empty app and names its own first roster rather than inheriting
  one it did not choose. There is no invite-code table — rotating the code is an
  env edit.
- **One login page.** Usernames are globally unique and case-insensitive — the
  username is what resolves the club, so there are no slugs or subdomains and the
  sign-in screen shows no club name. Nothing about a club is knowable before
  signing in.
- **Scoping.** Every tenant-owned table carries `club_id`, and every exported
  query in `db.js` takes `clubId` as its **first** argument. That is deliberate: a
  call site that forgets it throws immediately instead of quietly serving another
  club's rows. Every by-id lookup (`getRoster`, `getMember`, `getSession`, …)
  filters on `club_id` too — a UUID is hard to guess, but hard-to-guess is not
  authorization, and ids travel in URLs and screenshots.
- **Sign out everywhere.** The session cookie carries `{ clubId, loginId, iat }`.
  A password change stamps `clubs.sessions_valid_after`, and every cookie minted
  before that instant stops being accepted. With one password shared by a club's
  admins, that is the only way to evict someone who has left.
- **Lockout.** Nothing is ever emailed. A club that loses its password is let back
  in with `npm run reset-password -- <username>`, which also signs every device out.
  `contact_email` is stored per club purely so you can tell who is asking.

`server/multitenancy.test.js` stands up two clubs, populates both, and drives
every route as club A asserting it can never read or touch a club B row. It is the
one test that actually catches this class of bug.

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
  index.js            entry point: env check, schema, listen
  app.js              Fastify app factory — auth/registration routes, static
  auth.js             scrypt password check, signed httpOnly session cookie
  db.js               schema + club-scoped queries (clubId is always arg 1)
  routes/
    roster.js         roster CRUD + drag-and-drop reorder
    sessions.js       run the engine, save/list/fetch past sessions
    settings.js       per-club preferences
  scripts/
    db-check.js       is the database reachable and writable?
    reset-password.js lockout recovery
  engine/
    pairing.js        the matchup algorithm  (pure, no I/O, tenant-agnostic)
    rng.js            seeded PRNG
    pairing.test.js   32 tests
  multitenancy.test.js  17 tests: two clubs, full isolation
web/                  React frontend (Vite)
  src/lib/matchupPdf.js  the downloadable sheet (jsPDF, loaded on demand)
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

**Auth.** Each club's scrypt password hash lives in `club_logins`, keyed by a
globally unique username — that username is what resolves the club at sign-in. The
session is a signed `httpOnly` cookie rather than a localStorage token; login is
rate-limited to 10 attempts per 5 minutes and registration to 5 per hour. One row
per club today, but `club_logins` is its own table so that named per-admin logins
later become extra rows rather than a migration.

**The club name is tenant identity, not a preference.** It lives on `clubs.name`
rather than in the settings key/value table, even though the settings page is
still where it's edited.

**The downloadable sheet is generated, not screenshotted.** `matchupPdf.js` lays
the page out with jsPDF's text API, because the on-screen table is interactive —
score inputs, drag handles, tags — and none of that belongs on paper. jsPDF is
~390 kB, so it is dynamically imported the moment someone clicks download rather
than shipped in the main bundle; its optional `doc.html()` dependencies are
aliased away in `vite.config.js` since nothing reaches them.

**Rank storage.** Men and women are ranked **separately**, each list a contiguous
`1..N` rewritten in a single transaction on reorder, scoped to one roster inside
one club. `normalizeRanks(clubId)` is a repair tool rather than a boot step —
sweeping every roster in the database at startup would cost more with each club
that registers. The UI applies drags optimistically and reverts if the save fails.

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

`npm test` runs 70 tests across four files.

**Multi-tenancy (17).** Two clubs registered, populated and driven through the
real HTTP routes: roster snapshot, saved sessions and settings each scoped to one
club; a settings write that must not touch the other club; and club A refused when
it tries to rename, delete, read, copy, reorder, add to, or generate from club B's
rosters, members and sessions by id. Plus username collision across clubs, a wrong
invite code, sign-in resolving the club from the username, an anonymous caller
learning nothing, and "sign out everywhere" evicting every cookie issued before a
password change while the admin who made the change keeps working.

**Matchup PDF (8).** Header, teams, sit-outs and page numbering; scored and
unscored nights; an empty round; a departed player; long names wrapping; and
multi-page breaking.

**Standings (13).** Score-mode ranking arithmetic.

**Pairing engine (32).** Court capacity and doubles-only, sit-out fairness
across 7 rounds, single-gender courts (and correct reporting when the gender split
makes them impossible), mixed-team composition, rank grouping and team balance,
repeat-partner avoidance, preset matchups active in the right rounds only, preset
players never sitting out, partnerships rotating within a multi-round preset, two
simultaneous presets, exact-sides fixed matches, presets on non-consecutive
rounds, determinism per seed, and note consolidation (round attribution, merging
across rounds, and staying quiet about unused courts).

The API was smoke-tested end to end against a running server: health probe,
anonymous `/api/me` leaking nothing, registration, authed roster and settings, a
rejected invite code, a duplicate username, an uncookied request, the SPA
fallback, and `reset-password` listing registered clubs.

---

## Deploying

The server serves the built frontend from the same origin, so there's one process
and no CORS.

```bash
npm run build
NODE_ENV=production npm start
```

### Render + Turso

1. **Create the database.** Sign up at [turso.tech](https://turso.tech) (no card),
   create a database, and copy its `libsql://…` URL and an auth token.
2. **Deploy.** In Render: *New → Blueprint*, point it at this repo. `render.yaml`
   creates the service; fill in `INVITE_CODE`, `DATABASE_URL` and
   `DATABASE_AUTH_TOKEN` in the dashboard. `SESSION_SECRET` is generated for you.
3. **Register the first club** at the deployed URL using the invite code.

The schema is created automatically on first boot. The health check is
`/api/health`, a static route that touches no database — a Turso hiccup must not
read as a dead instance and get the service restarted.

`render.yaml` asks for the `starter` instance type. Render sleeps a *free* service
after 15 minutes idle, so the first request afterwards takes about a minute to
wake; with several clubs sharing one deployment that lands on whoever arrives
first. The database setup is unchanged either way.

---

## Backups

**Turso's free tier keeps a 24-hour point-in-time restore window.** Backups are
continuous — every commit is recoverable — but only for the last day. The paid
Developer, Scaler and Pro tiers extend that to 10, 30 and 90 days.

A day is enough to undo an accident somebody notices immediately. It is *not*
enough to catch a bad delete a week later, which for a club that meets weekly is
a realistic gap. If that matters, either move up a Turso tier or take periodic
dumps:

```bash
turso db shell <database> .dump > picklegen-$(date +%F).sql
```

Restoring is not in-place — it creates a **new** database, so the connection
string has to be updated afterwards:

```bash
turso db create picklegen-restored --from-db picklegen --timestamp 2026-08-29T12:00:00Z
turso db tokens create picklegen-restored
```

Then point `DATABASE_URL` and `DATABASE_AUTH_TOKEN` at the new database and
redeploy. You cannot restore into a database that already exists, the old one is
not deleted for you, and the restored copy counts against your database quota.

---

## Privacy

Clubs store the real names of their members. Nothing is shared between clubs,
nothing is sent to any third party, and the app sends no email of any kind.

A club can delete a player from its roster at any time; players are soft-deleted
so that saved sessions from before they left still render, and a hard delete of a
club's data can be done on request. Whoever runs a deployment should publish a
contact address for deletion requests — the `contact_email` captured at
registration is the address that club will be contacted at.
