// Simple in-memory registry of currently connected student sockets.
// Keyed by socket.id -> { studentId, admissionNumber, name, ip, connectedAt, examId }

const connectedClients = new Map();

function addClient(socketId, info) {
  connectedClients.set(socketId, { ...info, connectedAt: new Date().toISOString() });
}

function removeClient(socketId) {
  connectedClients.delete(socketId);
}

function updateClient(socketId, patch) {
  const existing = connectedClients.get(socketId);
  if (existing) connectedClients.set(socketId, { ...existing, ...patch });
}

function getAllClients() {
  return Array.from(connectedClients.values());
}

// One student can hold several sockets (lobby + exam, reconnects, tabs).
// Online counts must dedupe by student, preferring the exam-aware socket.
function getUniqueClients() {
  const byStudent = new Map();
  for (const client of connectedClients.values()) {
    const rawKey = client.studentId ?? client.admissionNumber;
    const key = rawKey === undefined || rawKey === null ? rawKey : String(rawKey);
    if (key === undefined || key === null) continue;
    const existing = byStudent.get(key);
    if (!existing || (!existing.examTitle && client.examTitle)) byStudent.set(key, client);
  }
  return Array.from(byStudent.values());
}

function getCount() {
  return getUniqueClients().length;
}

module.exports = { addClient, removeClient, updateClient, getAllClients, getUniqueClients, getCount };
