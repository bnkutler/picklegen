import {
  listRosters,
  getRoster,
  createRoster,
  renameRoster,
  deleteRoster,
  listMembers,
  getMember,
  createMember,
  updateMember,
  deleteMember,
  reorderMembers,
} from '../db.js';

const GENDERS = ['M', 'F'];

/** The whole roster picture for ONE club: every list, and every player. */
const snapshot = async (clubId) => ({
  rosters: await listRosters(clubId),
  members: await listMembers(clubId),
});

export default async function rosterRoutes(app) {
  app.get('/api/roster', async (request) => snapshot(request.club.id));

  // ------------------------------- rosters -------------------------------

  app.post('/api/rosters', async (request, reply) => {
    const clubId = request.club.id;
    const { name, copyFromRosterId } = request.body ?? {};
    if (!name || typeof name !== 'string' || !name.trim()) {
      return reply.code(400).send({ error: 'give the roster a name.' });
    }
    // The source roster must be one of this club's own.
    if (copyFromRosterId && !(await getRoster(clubId, copyFromRosterId))) {
      return reply.code(400).send({ error: 'no such roster to copy from.' });
    }
    const roster = await createRoster(clubId, { name, copyFromRosterId: copyFromRosterId || null });
    return reply.code(201).send({ roster, ...(await snapshot(clubId)) });
  });

  app.patch('/api/rosters/:id', async (request, reply) => {
    const clubId = request.club.id;
    const { name } = request.body ?? {};
    if (!name || typeof name !== 'string' || !name.trim()) {
      return reply.code(400).send({ error: 'a roster name cannot be empty.' });
    }
    const roster = await renameRoster(clubId, request.params.id, name);
    if (!roster) return reply.code(404).send({ error: 'no such roster.' });
    return { roster, ...(await snapshot(clubId)) };
  });

  app.delete('/api/rosters/:id', async (request, reply) => {
    const clubId = request.club.id;
    try {
      if (!(await deleteRoster(clubId, request.params.id))) {
        return reply.code(404).send({ error: 'no such roster.' });
      }
    } catch (err) {
      return reply.code(400).send({ error: err.message });
    }
    return snapshot(clubId);
  });

  // ------------------------------- players -------------------------------

  app.post('/api/roster', async (request, reply) => {
    const clubId = request.club.id;
    const { rosterId, name, gender, rank } = request.body ?? {};
    if (!name || typeof name !== 'string' || !name.trim()) {
      return reply.code(400).send({ error: 'a name is required.' });
    }
    if (!GENDERS.includes(gender)) {
      return reply.code(400).send({ error: "gender must be 'M' or 'F'." });
    }
    if (!rosterId || !(await getRoster(clubId, rosterId))) {
      return reply.code(400).send({ error: 'pick which roster this player belongs to.' });
    }
    const parsedRank = rank === undefined || rank === null ? undefined : Number(rank);
    if (parsedRank !== undefined && (!Number.isInteger(parsedRank) || parsedRank < 1)) {
      return reply.code(400).send({ error: 'rank must be a positive whole number.' });
    }
    const member = await createMember(clubId, { rosterId, name, gender, rank: parsedRank });
    return reply.code(201).send({ member, ...(await snapshot(clubId)) });
  });

  app.patch('/api/roster/:id', async (request, reply) => {
    const clubId = request.club.id;
    const { name, gender, rank } = request.body ?? {};
    if (gender !== undefined && !GENDERS.includes(gender)) {
      return reply.code(400).send({ error: "gender must be 'M' or 'F'." });
    }
    if (name !== undefined && (typeof name !== 'string' || !name.trim())) {
      return reply.code(400).send({ error: 'name cannot be empty.' });
    }
    const parsedRank = rank === undefined || rank === null ? undefined : Number(rank);
    if (parsedRank !== undefined && (!Number.isInteger(parsedRank) || parsedRank < 1)) {
      return reply.code(400).send({ error: 'rank must be a positive whole number.' });
    }
    const member = await updateMember(clubId, request.params.id, { name, gender, rank: parsedRank });
    if (!member) return reply.code(404).send({ error: 'no such member.' });
    return { member, ...(await snapshot(clubId)) };
  });

  app.delete('/api/roster/:id', async (request, reply) => {
    const clubId = request.club.id;
    const existing = await getMember(clubId, request.params.id);
    if (!existing || !existing.active) {
      return reply.code(404).send({ error: 'no such member.' });
    }
    await deleteMember(clubId, request.params.id);
    return snapshot(clubId);
  });

  // Reorder one gender list from the drag-and-drop UI: [bestRankedId, ...].
  // Each roster ranks its men and women independently, so a reorder names both.
  app.put('/api/roster/order', async (request, reply) => {
    const clubId = request.club.id;
    const { rosterId, gender, orderedIds } = request.body ?? {};
    if (!GENDERS.includes(gender)) {
      return reply.code(400).send({ error: "gender must be 'M' or 'F'." });
    }
    if (!rosterId || !(await getRoster(clubId, rosterId))) {
      return reply.code(400).send({ error: 'no such roster.' });
    }
    if (!Array.isArray(orderedIds)) {
      return reply.code(400).send({ error: 'orderedIds must be an array of member IDs.' });
    }
    try {
      await reorderMembers(clubId, rosterId, gender, orderedIds);
      return snapshot(clubId);
    } catch (err) {
      return reply.code(400).send({ error: err.message });
    }
  });
}
