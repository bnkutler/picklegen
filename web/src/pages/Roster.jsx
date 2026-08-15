import { useState, useMemo } from 'react';
import { api } from '../api.js';

// Men and women are ranked independently, so the roster is two separate
// ordered lists and a drag only ever reorders within one of them.
const GROUPS = [
  { gender: 'F', title: 'women' },
  { gender: 'M', title: 'men' },
];

export default function Roster({ roster, setRoster, onAuthLoss }) {
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const [newGender, setNewGender] = useState('F');
  const [newRank, setNewRank] = useState('');
  const [editingId, setEditingId] = useState(null);

  const byGender = useMemo(
    () => ({
      F: roster.filter((m) => m.gender === 'F'),
      M: roster.filter((m) => m.gender === 'M'),
    }),
    [roster],
  );

  function handleError(err) {
    onAuthLoss?.(err);
    setError(err.message);
  }

  async function persistOrder(gender, ordered) {
    const previous = roster;
    // Optimistic: renumber locally so the drag feels instant, then persist.
    const renumbered = ordered.map((m, i) => ({ ...m, rank: i + 1 }));
    setRoster(roster.filter((m) => m.gender !== gender).concat(renumbered));
    setError('');
    try {
      const { members } = await api.reorderRoster(gender, ordered.map((m) => m.id));
      setRoster(members);
    } catch (err) {
      setRoster(previous);
      handleError(err);
    }
  }

  async function addMember(e) {
    e.preventDefault();
    if (!newName.trim()) return;
    setError('');
    try {
      const rank = newRank.trim() === '' ? undefined : Number(newRank);
      const { members } = await api.addMember({ name: newName.trim(), gender: newGender, rank });
      setRoster(members);
      setNewName('');
      setNewRank('');
      setAdding(false);
    } catch (err) {
      handleError(err);
    }
  }

  async function saveEdit(id, patch) {
    setError('');
    try {
      const { members } = await api.updateMember(id, patch);
      setRoster(members);
      setEditingId(null);
    } catch (err) {
      handleError(err);
    }
  }

  async function remove(member) {
    if (!member || !confirm(`remove ${member.name} from the roster?`)) return;
    setError('');
    try {
      const { members } = await api.removeMember(member.id);
      setRoster(members);
      setEditingId(null);
    } catch (err) {
      handleError(err);
    }
  }

  const editing = roster.find((m) => m.id === editingId);
  const groupSize = byGender[newGender].length;

  return (
    <>
      <div className="card">
        <div className="card-head">
          <h1>club roster</h1>
          <button className="btn-secondary btn-sm" onClick={() => setAdding((v) => !v)}>
            {adding ? 'cancel' : '+ add player'}
          </button>
        </div>
        <p className="hint">
          men and women are ranked separately, each starting at 1 for the strongest player. drag a
          row — or use the arrows — to reorder within a list. changes save automatically.
        </p>

        {error && <div className="msg msg-error">{error}</div>}

        {adding && (
          <form onSubmit={addMember} style={{ marginBottom: 16 }}>
            <div className="field">
              <label htmlFor="new-name">name</label>
              <input
                id="new-name"
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Jane Smith"
                autoFocus
                required
              />
            </div>
            <div className="field">
              <label htmlFor="new-gender">list</label>
              <select
                id="new-gender"
                value={newGender}
                onChange={(e) => setNewGender(e.target.value)}
              >
                <option value="F">women</option>
                <option value="M">men</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="new-rank">
                rank in the {newGender === 'F' ? 'women' : 'men'}'s list (blank = bottom)
              </label>
              <input
                id="new-rank"
                type="number"
                min="1"
                max={groupSize + 1}
                value={newRank}
                onChange={(e) => setNewRank(e.target.value)}
                placeholder={String(groupSize + 1)}
              />
            </div>
            <button className="btn-primary">add to roster</button>
          </form>
        )}

        {roster.length === 0 ? (
          <p className="empty">no members yet. add your first player above.</p>
        ) : (
          GROUPS.map(({ gender, title }) => (
            <RankedGroup
              key={gender}
              title={title}
              members={byGender[gender]}
              editingId={editingId}
              onEdit={setEditingId}
              onSave={saveEdit}
              onCancelEdit={() => setEditingId(null)}
              onReorder={(ordered) => persistOrder(gender, ordered)}
            />
          ))
        )}
      </div>

      {editing && (
        <div className="card">
          <button className="btn-danger" onClick={() => remove(editing)}>
            remove {editing.name} from the roster
          </button>
          <p className="hint" style={{ margin: '9px 0 0' }}>
            past matchups that include them stay readable in history.
          </p>
        </div>
      )}
    </>
  );
}

function RankedGroup({ title, members, editingId, onEdit, onSave, onCancelEdit, onReorder }) {
  const [draggingId, setDraggingId] = useState(null);
  const [dragOverId, setDragOverId] = useState(null);

  function moveBy(index, delta) {
    const target = index + delta;
    if (target < 0 || target >= members.length) return;
    const next = members.slice();
    [next[index], next[target]] = [next[target], next[index]];
    onReorder(next);
  }

  function drop(targetId) {
    setDragOverId(null);
    const from = members.findIndex((m) => m.id === draggingId);
    const to = members.findIndex((m) => m.id === targetId);
    setDraggingId(null);
    if (from < 0 || to < 0 || from === to) return;
    const next = members.slice();
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    onReorder(next);
  }

  return (
    <div className="gender-group">
      <div className="gender-head">
        <span className="gender-title">{title}</span>
        <span className="gender-count">
          {members.length} {members.length === 1 ? 'player' : 'players'}
        </span>
      </div>

      {members.length === 0 ? (
        <p className="empty" style={{ padding: '12px 0' }}>
          nobody in this list yet.
        </p>
      ) : (
        <ul className="roster-list">
          {members.map((member, i) => (
            <li
              key={member.id}
              className={[
                'roster-row',
                draggingId === member.id ? 'dragging' : '',
                dragOverId === member.id ? 'drag-over' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              draggable
              onDragStart={() => setDraggingId(member.id)}
              onDragEnd={() => {
                setDraggingId(null);
                setDragOverId(null);
              }}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOverId(member.id);
              }}
              onDragLeave={() => setDragOverId((id) => (id === member.id ? null : id))}
              onDrop={(e) => {
                e.preventDefault();
                drop(member.id);
              }}
            >
              <span className="grip" aria-hidden="true">⠿</span>
              <span className="rank-badge">{member.rank}</span>

              {editingId === member.id ? (
                <EditRow member={member} onSave={onSave} onCancel={onCancelEdit} />
              ) : (
                <>
                  <span className="roster-name">{member.name}</span>
                  <div className="move-btns">
                    <button
                      onClick={() => moveBy(i, -1)}
                      disabled={i === 0}
                      aria-label={`move ${member.name} up`}
                    >
                      ▲
                    </button>
                    <button
                      onClick={() => moveBy(i, 1)}
                      disabled={i === members.length - 1}
                      aria-label={`move ${member.name} down`}
                    >
                      ▼
                    </button>
                  </div>
                  <button className="btn-ghost btn-sm" onClick={() => onEdit(member.id)}>
                    edit
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function EditRow({ member, onSave, onCancel }) {
  const [name, setName] = useState(member.name);
  const [gender, setGender] = useState(member.gender);

  return (
    <>
      <input
        type="text"
        value={name}
        onChange={(e) => setName(e.target.value)}
        style={{ flex: 1, minWidth: 0 }}
        aria-label="name"
      />
      <select
        value={gender}
        onChange={(e) => setGender(e.target.value)}
        style={{ width: 'auto' }}
        aria-label="list"
      >
        <option value="F">women</option>
        <option value="M">men</option>
      </select>
      <button className="btn-primary btn-sm" onClick={() => onSave(member.id, { name, gender })}>
        save
      </button>
      <button className="btn-ghost btn-sm" onClick={onCancel}>
        cancel
      </button>
    </>
  );
}
