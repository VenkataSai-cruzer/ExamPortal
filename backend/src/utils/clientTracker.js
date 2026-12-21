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

function getCount() {
  return connectedClients.size;
}

module.exports = { addClient, removeClient, updateClient, getAllClients, getCount };
