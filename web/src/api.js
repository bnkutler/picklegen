// Thin fetch wrapper. Cookies carry the session, so every call is same-origin
// with credentials included and no token handling on the client.

class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function request(path, { method = 'GET', body } = {}) {
  let response;
  try {
    response = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError('could not reach the server. check your connection.', 0);
  }

  let payload = null;
  const text = await response.text();
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
  }

  if (!response.ok) {
    throw new ApiError(payload?.error || `request failed (${response.status}).`, response.status);
  }
  return payload;
}

export const api = {
  me: () => request('/api/me'),
  login: (username, password) => request('/api/login', { method: 'POST', body: { username, password } }),
  logout: () => request('/api/logout', { method: 'POST' }),

  // Registering a club signs that browser straight in, so the caller can go
  // to the app the same way it does after a login.
  register: (body) => request('/api/clubs', { method: 'POST', body }),
  changePassword: (currentPassword, newPassword) =>
    request('/api/password', { method: 'POST', body: { currentPassword, newPassword } }),

  // Every roster call answers with the same { rosters, members } snapshot, so
  // the client never has to stitch a mutation into its own copy of the data.
  getRoster: () => request('/api/roster'),
  addRoster: (body) => request('/api/rosters', { method: 'POST', body }),
  renameRoster: (id, name) => request(`/api/rosters/${id}`, { method: 'PATCH', body: { name } }),
  removeRoster: (id) => request(`/api/rosters/${id}`, { method: 'DELETE' }),

  addMember: (member) => request('/api/roster', { method: 'POST', body: member }),
  updateMember: (id, patch) => request(`/api/roster/${id}`, { method: 'PATCH', body: patch }),
  removeMember: (id) => request(`/api/roster/${id}`, { method: 'DELETE' }),
  reorderRoster: (rosterId, gender, orderedIds) =>
    request('/api/roster/order', { method: 'PUT', body: { rosterId, gender, orderedIds } }),

  getSettings: () => request('/api/settings'),
  saveSettings: (patch) => request('/api/settings', { method: 'PUT', body: patch }),

  generate: (payload) => request('/api/generate', { method: 'POST', body: payload }),

  saveSession: (payload) => request('/api/sessions', { method: 'POST', body: payload }),
  listSessions: () => request('/api/sessions'),
  getSession: (id) => request(`/api/sessions/${id}`),
  deleteSession: (id) => request(`/api/sessions/${id}`, { method: 'DELETE' }),
};

export { ApiError };
