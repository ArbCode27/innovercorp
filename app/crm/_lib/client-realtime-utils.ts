import type { Client } from "./types";

/** Upsert a client row into the in-memory CRM list. */
export const upsertClientInList = (
  clients: Client[],
  incoming: Client,
): Client[] => {
  const incomingId = Number(incoming.id);
  const exists = clients.some((client) => Number(client.id) === incomingId);
  if (!exists) {
    return [...clients, incoming];
  }

  return clients.map((client) =>
    Number(client.id) === incomingId ? { ...client, ...incoming } : client,
  );
};
