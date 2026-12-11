import type { Client } from "./types";

export type SaeLinkCandidate = {
  abonadoId: string;
  nroContrato: string | null;
  cedula: string | null;
  nombre: string | null;
  estado: string | null;
  franquicia: string | null;
  direccion: string | null;
};

type SaeSearchRow = {
  abonadoId: string | null;
  nroContrato: string | null;
  cedula: string | null;
  estado: string | null;
  nombreAbonado: string | null;
  franquiciaNombre: string | null;
  direccionServicio?: string | null;
};

const toCandidate = (row: SaeSearchRow): SaeLinkCandidate | null => {
  const abonadoId = String(row.abonadoId || row.nroContrato || "").trim();
  if (!abonadoId) return null;
  return {
    abonadoId,
    nroContrato: row.nroContrato,
    cedula: row.cedula,
    nombre: row.nombreAbonado,
    estado: row.estado,
    franquicia: row.franquiciaNombre,
    direccion: row.direccionServicio || null,
  };
};

const parseError = (payload: { error?: string }, fallback: string) => {
  throw new Error(payload.error || fallback);
};

export const saeLinkService = {
  async search(input: {
    agentId: number;
    query: string;
  }): Promise<SaeLinkCandidate[]> {
    const trimmed = input.query.trim();
    const digits = trimmed.replace(/\D/g, "");
    const letters = trimmed.replace(/[^A-Za-zÁÉÍÓÚÜÑáéíóúüñ]/g, "");
    const body: Record<string, string | number> = {
      agent_id: input.agentId,
      limit: 20,
    };

    if (digits.length >= 4 && digits.length >= letters.length) {
      body.cedula = digits;
    } else if (letters.length >= 3) {
      body.nombre = trimmed;
    } else {
      throw new Error(
        "Indica al menos 4 dígitos de cédula o 3 letras del nombre.",
      );
    }

    const response = await fetch("/api/crm/sae/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const payload = (await response.json()) as {
      error?: string;
      data?: SaeSearchRow[];
    };
    if (!response.ok) parseError(payload, "No se pudo buscar en SAE");

    return (payload.data || [])
      .map(toCandidate)
      .filter((item): item is SaeLinkCandidate => Boolean(item));
  },

  async linkToConversation(input: {
    agentId: number;
    conversationId: number;
    clientId?: number | null;
    phone?: string | null;
    candidate: SaeLinkCandidate;
  }): Promise<{ clientId: number; name: string | null; cedula: string | null }> {
    const response = await fetch("/api/crm/sae/link", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        agent_id: input.agentId,
        conversationId: input.conversationId,
        clientId: input.clientId ?? null,
        phone: input.phone ?? null,
        abonadoId: input.candidate.abonadoId,
        nroContrato: input.candidate.nroContrato,
        cedula: input.candidate.cedula,
        nombre: input.candidate.nombre,
        estado: input.candidate.estado,
        franquicia: input.candidate.franquicia,
        direccion: input.candidate.direccion,
      }),
    });
    const payload = (await response.json()) as {
      error?: string;
      clientId?: number;
      name?: string | null;
      cedula?: string | null;
    };
    if (!response.ok) parseError(payload, "No se pudo vincular el abonado SAE");
    if (!payload.clientId) throw new Error("No se recibió el cliente vinculado");

    return {
      clientId: payload.clientId,
      name: payload.name ?? null,
      cedula: payload.cedula ?? null,
    };
  },

  async unlinkFromClient(input: {
    agentId: number;
    clientId: number;
  }): Promise<Client> {
    const response = await fetch("/api/crm/sae/unlink", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        agent_id: input.agentId,
        clientId: input.clientId,
      }),
    });
    const payload = (await response.json()) as {
      error?: string;
      client?: Client;
    };
    if (!response.ok) parseError(payload, "No se pudo desvincular el cliente");
    if (!payload.client) throw new Error("No se recibió el cliente actualizado");
    return payload.client;
  },
};
