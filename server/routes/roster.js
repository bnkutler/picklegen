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

/** The whole roster picture in one payload: every list, and every player. */
const snapshot = async () => ({ rosters: await listRosters(), members: await listMembers() });

export default async function rosterRoutes(app) {
  app.get('/api/roster', async () => snapshot());

  // ------------------------------- rosters -------------------------------

  app.post('/api/rosters', async (request, reply) => {
    const { name, copyFromRosterId } = request.body ?? {};
    if (!name || typeof name !== 'string' || !name.trim()) {
      return reply.code(400).send({ error: 'give the roster a name.' });
    }
    if (copyFromRosterId && !(await getRoster(copyFromRosterId))) {
      return reply.code(400).send({ error: 'no such roster to copy from.' });
    }
    const roster = await createRoster({ name, copyFromRosterId: copyFromRosterId || null });
    return reply.code(201).send({ roster, ...(await snapshot()) });
  });

  app.patch('/api/rosters/:id', async (request, reply) => {
    const { name } = request.body ?? {};
    if (!name || typeof name !== 'string' || !name.trim()) {
      return reply.code(400).send({ error: 'a roster name cannot be empty.' });
    }
    const roster = await renameRoster(request.params.id, name);
    if (!roster) return reply.code(404).send({ error: 'no such roster.' });
    return { roster, ...(await snapshot()) };
  });

  app.delete('/api/rosters/:id', async (request, reply) => {
    try {
      if (!(await deleteRoster(request.params.id))) {
        return reply.code(404).send({ error: 'no such roster.' });
      }
    } catch (err) {
      return reply.code(400).send({ error: err.message });
    }
    return snapshot();
  });

  // ------------------------------- players -------------------------------

  app.post('/api/roster', async (request, reply) => {
    const { rosterId, name, gender, rank } = request.body ?? {};
    if (!name || typeof name !== 'string' || !name.trim()) {
      return reply.code(400).send({ error: 'a name is required.' });
    }
    if (!GENDERS.includes(gender)) {
      return reply.code(400).send({ error: "gender must be 'M' or 'F'." });
    }
    if (!rosterId || !(await getRoster(rosterId))) {
      return reply.code(400).send({ error: 'pick which roster this player belongs to.' });
    }
    const parsedRank = rank === undefined || rank === null ? undefined : Number(rank);
    if (parsedRank !== undefined && (!Number.isInteger(parsedRank) || parsedRank < 1)) {
      return reply.code(400).send({ error: 'rank must be a positive whole number.' });
    }
    const member = await createMember({ rosterId, name, gender, rank: parsedRank });
    return reply.code(201).send({ member, ...(await snapshot()) });
  });

  app.patch('/api/roster/:id', async (request, reply) => {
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
    const member = await updateMember(request.params.id, { name, gender, rank: parsedRank });
    if (!member) return reply.code(404).send({ error: 'no such member.' });
    return { member, ...(await snapshot()) };
  });

  app.delete('/api/roster/:id', async (request, reply) => {
    const existing = await getMember(request.params.id);
    if (!existing || !existing.active) {
      return reply.code(404).send({ error: 'no such member.' });
    }
    await deleteMember(request.params.id);
    return snapshot();
  });

  // Reorder one gender list from the drag-and-drop UI: [bestRankedId, ...].
  // Each roster ranks its men and women independently, so a reorder names both.
  app.put('/api/roster/order', async (request, reply) => {
    const { rosterId, gender, orderedIds } = request.body ?? {};
    if (!GENDERS.includes(gender)) {
      return reply.code(400).send({ error: "gender must be 'M' or 'F'." });
    }
    if (!rosterId || !(await getRoster(rosterId))) {
      return reply.code(400).send({ error: 'no such roster.' });
    }
    if (!Array.isArray(orderedIds)) {
      return reply.code(400).send({ error: 'orderedIds must be an array of member IDs.' });
    }
    try {
      await reorderMembers(rosterId, gender, orderedIds);
      return snapshot();
    } catch (err) {
      return reply.code(400).send({ error: err.message });
    }
  });
}
