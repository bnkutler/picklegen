import { getSettings, saveSettings, RANKING_RULES } from '../db.js';
import { MIN_RANK_GROUP } from '../engine/pairing.js';

export default async function settingsRoutes(app) {
  app.get('/api/settings', async (request) => ({ settings: await getSettings(request.club.id) }));

  app.put('/api/settings', async (request, reply) => {
    const { clubName, rankStrength, scoreRanking } = request.body ?? {};

    if (scoreRanking !== undefined && !RANKING_RULES.includes(scoreRanking)) {
      return reply
        .code(400)
        .send({ error: `score mode ranking must be one of: ${RANKING_RULES.join(', ')}.` });
    }

    // The club name is tenant identity now -- it lives on clubs.name rather
    // than in the settings table -- but this is still where it is edited.
    if (clubName !== undefined) {
      if (typeof clubName !== 'string' || !clubName.trim()) {
        return reply.code(400).send({ error: 'the club name cannot be empty.' });
      }
      if (clubName.trim().length > 60) {
        return reply.code(400).send({ error: 'keep the club name under 60 characters.' });
      }
    }

    if (rankStrength !== undefined) {
      const problem = validateRankStrength(rankStrength);
      if (problem) return reply.code(400).send({ error: problem });
    }

    return {
      settings: await saveSettings(request.club.id, { clubName, rankStrength, scoreRanking }),
    };
  });
}

/**
 * Custom rank groups have to be playable and ordered: a group smaller than a
 * court is meaningless, and "high" must stay tighter than "medium", which must
 * stay tighter than "low" -- otherwise the slider would run backwards.
 */
function validateRankStrength(rankStrength) {
  if (!rankStrength || typeof rankStrength !== 'object') return 'rank strength is malformed.';
  if (!['auto', 'custom'].includes(rankStrength.mode)) {
    return "rank strength mode must be 'auto' or 'custom'.";
  }
  if (rankStrength.mode === 'auto') return null;

  const groups = rankStrength.groups ?? {};
  for (const level of ['high', 'medium', 'low']) {
    const n = Number(groups[level]);
    if (!Number.isInteger(n) || n < MIN_RANK_GROUP) {
      return `${level} must be a whole number of ${MIN_RANK_GROUP} or more.`;
    }
  }
  if (!(Number(groups.high) < Number(groups.medium))) {
    return 'high must be a smaller group than medium.';
  }
  if (!(Number(groups.medium) < Number(groups.low))) {
    return 'medium must be a smaller group than low.';
  }
  return null;
}
