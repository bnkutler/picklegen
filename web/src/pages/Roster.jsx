import { useState, useMemo, useEffect } from 'react';
import { api } from '../api.js';
import ConfirmButton from '../components/ConfirmButton.jsx';

// A club can keep several rosters — a full membership list, a Tuesday-night
// group, last season's ladder. Each is its own ranked list, and within one
// roster men and women are ranked independently, so a drag only ever reorders
// inside a single roster's single gender list.
const GROUPS = [
  { gender: 'F', title: 'women' },
  { gender: 'M', title: 'men' },
];

export default function Roster({ rosters, members, applySnapshot, onAuthLoss }) {
  const [error, setError] = useState('');
  const [selectedId, setSelectedId] = useState(null);
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const [newGender, setNewGender] = useState('F');
  const [newRank, setNewRank] = useState('');
  const [editingId, setEditingId] = useState(null);

  // Follow the roster list: pick the first one to start with, and move off any
  // roster that gets deleted.
  useEffect(() => {
    if (rosters.length === 0) return;
    if (!rosters.some((r) => r.id === selectedId)) setSelectedId(rosters[0].id);
  }, [rosters, selectedId]);

  const selected = rosters.find((r) => r.id === selectedId) ?? null;

  const byGender = useMemo(
    () => ({
      F: members.filter((m) => m.rosterId === selectedId && m.gender === 'F'),
      M: members.filter((m) => m.rosterId === selectedId && m.gender === 'M'),
    }),
    [members, selectedId],
  );

  const playerCount = byGender.F.length + byGender.M.length;

  function handleError(err) {
    onAuthLoss?.(err);
    setError(err.message);
  }

  const run = async (fn) => {
    setError('');
    try {
      applySnapshot(await fn());
      return true;
    } catch (err) {
      handleError(err);
      return false;
    }
  };

  async function persistOrder(gender, ordered) {
    setError('');
    try {
      applySnapshot(await api.reorderRoster(selectedId, gender, ordered.map((m) => m.id)));
    } catch (err) {
      handleError(err);
    }
  }

  async function addMember(e) {
    e.preventDefault();
    if (!newName.trim()) return;
    const rank = newRank.trim() === '' ? undefined : Number(newRank);
    const ok = await run(() =>
      api.addMember({ rosterId: selectedId, name: newName.trim(), gender: newGender, rank }),
    );
    if (ok) {
      setNewName('');
      setNewRank('');
    }
  }

  async function removeRoster() {
    if (!selected) return;
    await run(() => api.removeRoster(selected.id));
  }

  // Short enough to sit in the row next to the button. The reassurance about
  // saved matchups moves to the hint below, where it can be read unhurried.
  const removeRosterQuestion = selected
    ? playerCount === 0
      ? 'delete this roster?'
      : `delete this roster and its ${playerCount} players?`
    : '';

  const editing = members.find((m) => m.id === editingId);
  const groupSize = byGender[newGender].length;

  return (
    <>
      <div className="card">
        <div className="card-head">
          <h1>club rosters</h1>
          <button className="btn-secondary btn-sm" onClick={() => setCreating((v) => !v)}>
            {creating ? 'cancel' : '+ add roster'}
          </button>
        </div>
        <p className="hint">
          each roster is its own ranked list. men and women are ranked separately within a roster,
          each starting at 1 for the strongest player.
        </p>

        {error && <div className="msg msg-error">{error}</div>}

        {creating && (
          <NewRosterForm
            rosters={rosters}
            onCreate={async (body) => {
              setError('');
              try {
                const snapshot = await api.addRoster(body);
                applySnapshot(snapshot);
                setSelectedId(snapshot.roster.id);
                setCreating(false);
              } catch (err) {
                handleError(err);
              }
            }}
          />
        )}

        {rosters.length === 0 && !creating && (
          <p className="empty">
            no rosters yet — add one to start listing players.
          </p>
        )}

        {rosters.length > 1 && (
          <div className="roster-switch" role="tablist" aria-label="rosters">
            {rosters.map((r) => (
              <button
                key={r.id}
                role="tab"
                aria-selected={r.id === selectedId}
                className="roster-chip"
                onClick={() => {
                  setSelectedId(r.id);
                  setEditingId(null);
                  setRenaming(false);
                }}
              >
                {r.name}
                <span className="roster-chip-count">
                  {members.filter((m) => m.rosterId === r.id).length}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      {selected && (
        <div className="card">
          <div className="card-head">
            {renaming ? (
              <RenameForm
                roster={selected}
                onCancel={() => setRenaming(false)}
                onSave={async (name) => {
                  if (await run(() => api.renameRoster(selected.id, name))) setRenaming(false);
                }}
              />
            ) : (
              <>
                <h2>{selected.name}</h2>
                <div className="btn-row">
                  <button className="btn-ghost btn-sm" onClick={() => setRenaming(true)}>
                    rename
                  </button>
                  <button
                    className="btn-secondary btn-sm"
                    onClick={() => setAdding((v) => !v)}
                  >
                    {adding ? 'cancel' : '+ add player'}
                  </button>
                  {rosters.length > 1 && (
                    <ConfirmButton
                      className="btn-danger btn-sm"
                      question={removeRosterQuestion}
                      onConfirm={removeRoster}
                      title={`delete the roster "${selected.name}" — saved matchups stay readable`}
                    >
                      delete roster
                    </ConfirmButton>
                  )}
                </div>
              </>
            )}
          </div>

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
              <button className="btn-primary">add to {selected.name}</button>
            </form>
          )}

          {playerCount === 0 ? (
            <p className="empty">no players in this roster yet. add your first one above.</p>
          ) : (
            GROUPS.map(({ gender, title }) => (
              <RankedGroup
                key={gender}
                title={title}
                members={byGender[gender]}
                editingId={editingId}
                onEdit={setEditingId}
                onSave={async (id, patch) => {
                  if (await run(() => api.updateMember(id, patch))) setEditingId(null);
                }}
                onDelete={async (member) => {
                  if (await run(() => api.removeMember(member.id))) setEditingId(null);
                }}
                onCancelEdit={() => setEditingId(null)}
                onReorder={(ordered) => persistOrder(gender, ordered)}
              />
            ))
          )}
          <p className="hint" style={{ margin: '4px 0 0' }}>
            drag a row — or use the arrows — to reorder within a list. changes save automatically.
          </p>
        </div>
      )}

    </>
  );
}

/** Name a new roster, optionally starting from a copy of an existing one. */
function NewRosterForm({ rosters, onCreate }) {
  const [name, setName] = useState('');
  const [copyFromRosterId, setCopyFrom] = useState('');

  return (
    <form
      className="preset-card"
      style={{ marginBottom: 14 }}
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) onCreate({ name: name.trim(), copyFromRosterId: copyFromRosterId || null });
      }}
    >
      <div className="field">
        <label htmlFor="roster-name">roster name</label>
        <input
          id="roster-name"
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="tuesday night"
          autoFocus
          required
        />
      </div>
      <div className="field">
        <label htmlFor="roster-copy">start from</label>
        <select
          id="roster-copy"
          value={copyFromRosterId}
          onChange={(e) => setCopyFrom(e.target.value)}
        >
          <option value="">an empty list</option>
          {rosters.map((r) => (
            <option key={r.id} value={r.id}>
              a copy of {r.name}
            </option>
          ))}
        </select>
      </div>
      <p className="hint">
        a copy takes a snapshot of that roster's players and their rankings. editing either list
        afterwards leaves the other alone.
      </p>
      {/* The card header already offers a cancel; one is enough. */}
      <button className="btn-primary btn-sm">create roster</button>
    </form>
  );
}

function RenameForm({ roster, onSave, onCancel }) {
  const [name, setName] = useState(roster.name);
  return (
    <form
      style={{ display: 'flex', gap: 6, alignItems: 'center', width: '100%' }}
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) onSave(name.trim());
      }}
    >
      <input
        type="text"
        value={name}
        onChange={(e) => setName(e.target.value)}
        aria-label="roster name"
        autoFocus
        required
      />
      <button className="btn-primary btn-sm">save</button>
      <button type="button" className="btn-ghost btn-sm" onClick={onCancel}>
        cancel
      </button>
    </form>
  );
}

function RankedGroup({ title, members, editingId, onEdit, onSave, onDelete, onCancelEdit, onReorder }) {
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
                <EditRow
                  member={member}
                  onSave={onSave}
                  onDelete={onDelete}
                  onCancel={onCancelEdit}
                />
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

function EditRow({ member, onSave, onDelete, onCancel }) {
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
      <ConfirmButton
        className="icon-danger"
        question={`remove ${member.name}?`}
        confirmLabel="remove"
        onConfirm={() => onDelete(member)}
        title={`remove ${member.name}`}
        aria-label={`remove ${member.name} from this roster`}
      >
        {/* trash can */}
        <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
          <path
            d="M2.5 4h11M6.5 4V2.5h3V4M4 4l.6 9a1 1 0 0 0 1 .9h4.8a1 1 0 0 0 1-.9L12 4M6.6 6.6v4.8M9.4 6.6v4.8"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </ConfirmButton>
      <button className="btn-ghost btn-sm" onClick={onCancel}>
        cancel
      </button>
    </>
  );
}
