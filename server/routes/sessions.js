import { listMembers, getSettings, saveSession, listSessions, getSession, deleteSession } from '../db.js';
import { generateMatchups } from '../engine/pairing.js';
import { randomSeed } from '../engine/rng.js';

const STRENGTHS = ['low', 'medium', 'high'];

export default async function sessionRoutes(app) {
  /**
   * Run the pairing engine.
   * Body: { plan, presentPlayerIds, seed? }
   * Returns the matchups without saving — the admin saves explicitly, so a
   * regenerate doesn't litter the history with discarded attempts.
   */
  app.post('/api/generate', async (request, reply) => {
    const clubId = request.club.id;
    const { plan, presentPlayerIds, seed } = request.body ?? {};

    const invalid = validatePlan(plan);
    if (invalid) return reply.code(400).send({ error: invalid });

    if (!Array.isArray(presentPlayerIds) || presentPlayerIds.length === 0) {
      return reply.code(400).send({ error: 'select who is playing today first.' });
    }

    // Scoped to the caller's club, so an id from another club simply is not
    // in the map and falls out as "no longer on the roster" below.
    const roster = await listMembers(clubId);
    const byId = new Map(roster.map((m) => [m.id, m]));
    const players = presentPlayerIds.map((id) => byId.get(id)).filter(Boolean);

    if (players.length !== presentPlayerIds.length) {
      return reply.code(400).send({ error: 'some selected players are no longer on the roster.' });
    }
    // Ranks are numbered per roster, so a #1 from one list and a #1 from
    // another would be treated as equals. Refuse rather than pair nonsense.
    if (new Set(players.map((p) => p.rosterId)).size > 1) {
      return reply.code(400).send({ error: 'everyone playing has to come from the same roster.' });
    }

    // The plan names a rank strength; the club's settings say what that means
    // in players. Resolving here (not on the client) keeps the two in step,
    // and the resolved plan is what gets saved, so history replays honestly
    // even if the settings change later.
    const settings = await getSettings(clubId);
    const strength = STRENGTHS.includes(plan.rankStrength) ? plan.rankStrength : 'medium';
    const resolvedPlan = {
      ...plan,
      rankStrength: strength,
      rankGroupSize: settings.rankStrength.groups[strength],
    };

    const usedSeed = Number.isInteger(seed) ? seed >>> 0 : randomSeed();
    const result = generateMatchups({ plan: resolvedPlan, players, seed: usedSeed });

    return {
      result,
      seed: usedSeed,
      plan: resolvedPlan,
      players: players.map((p) => ({ id: p.id, name: p.name, gender: p.gender, rank: p.rank })),
    };
  });

  /** Save a generated set of matchups so it shows up in history. */
  app.post('/api/sessions', async (request, reply) => {
    const { label, instruction, plan, players, result, seed, scores } = request.body ?? {};

    const invalid = validatePlan(plan);
    if (invalid) return reply.code(400).send({ error: invalid });
    if (!result || !Array.isArray(result.rounds)) {
      return reply.code(400).send({ error: 'nothing to save — generate the matchups first.' });
    }
    if (!Array.isArray(players) || players.length === 0) {
      return reply.code(400).send({ error: 'nothing to save — no players recorded.' });
    }

    const saved = await saveSession(request.club.id, {
      label: (typeof label === 'string' && label.trim()) || defaultLabel(),
      instruction: typeof instruction === 'string' ? instruction : '',
      seed: Number.isInteger(seed) ? seed : 0,
      plan,
      players,
      result,
      // Scores are optional -- a session saved before anyone played is still
      // worth keeping, and an unscored night has none.
      scores: scores && typeof scores === 'object' && Object.keys(scores).length > 0 ? scores : null,
    });

    return reply.code(201).send({ session: saved });
  });

  app.get('/api/sessions', async (request) => ({ sessions: await listSessions(request.club.id) }));

  app.get('/api/sessions/:id', async (request, reply) => {
    const session = await getSession(request.club.id, request.params.id);
    if (!session) return reply.code(404).send({ error: 'no such saved session.' });
    return { session };
  });

  app.delete('/api/sessions/:id', async (request, reply) => {
    if (!(await deleteSession(request.club.id, request.params.id))) {
      return reply.code(404).send({ error: 'no such saved session.' });
    }
    return { ok: true };
  });
}

function validatePlan(plan) {
  if (!plan || typeof plan !== 'object') return 'a round plan is required.';
  if (!Number.isInteger(plan.courts) || plan.courts < 1) return 'the plan needs at least one court.';
  if (!Array.isArray(plan.rounds) || plan.rounds.length === 0) return 'the plan needs at least one round.';
  for (const round of plan.rounds) {
    if (!round || !['mixed', 'gendered', 'any'].includes(round.type)) {
      return 'each round needs a type of mixed, gendered, or any.';
    }
  }
  return null;
}

function defaultLabel() {
  return new Date().toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}
