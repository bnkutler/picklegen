import {
  listMembers,
  getMember,
  createMember,
  updateMember,
  deleteMember,
  reorderMembers,
} from '../db.js';

const GENDERS = ['M', 'F'];

export default async function rosterRoutes(app) {
  app.get('/api/roster', async () => ({ members: await listMembers() }));

  app.post('/api/roster', async (request, reply) => {
    const { name, gender, rank } = request.body ?? {};
    if (!name || typeof name !== 'string' || !name.trim()) {
      return reply.code(400).send({ error: 'a name is required.' });
    }
    if (!GENDERS.includes(gender)) {
      return reply.code(400).send({ error: "gender must be 'M' or 'F'." });
    }
    const parsedRank = rank === undefined || rank === null ? undefined : Number(rank);
    if (parsedRank !== undefined && (!Number.isInteger(parsedRank) || parsedRank < 1)) {
      return reply.code(400).send({ error: 'rank must be a positive whole number.' });
    }
    const member = await createMember({ name, gender, rank: parsedRank });
    return reply.code(201).send({ member, members: await listMembers() });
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
    return { member, members: await listMembers() };
  });

  app.delete('/api/roster/:id', async (request, reply) => {
    const existing = await getMember(request.params.id);
    if (!existing || !existing.active) {
      return reply.code(404).send({ error: 'no such member.' });
    }
    await deleteMember(request.params.id);
    return { members: await listMembers() };
  });

  // Reorder one gender's list from the drag-and-drop UI: [bestRankedId, ...].
  // Men and women are ranked independently, so a reorder names its gender.
  app.put('/api/roster/order', async (request, reply) => {
    const { gender, orderedIds } = request.body ?? {};
    if (!GENDERS.includes(gender)) {
      return reply.code(400).send({ error: "gender must be 'M' or 'F'." });
    }
    if (!Array.isArray(orderedIds)) {
      return reply.code(400).send({ error: 'orderedIds must be an array of member IDs.' });
    }
    try {
      return { members: await reorderMembers(gender, orderedIds) };
    } catch (err) {
      return reply.code(400).send({ error: err.message });
    }
  });
}
