import { describe, expect, it } from "vitest";
import { mergeThreadState, pickThreadSurvivor, type OpenThread } from "./conversation-thread";

const thread = (overrides: Partial<OpenThread> & Pick<OpenThread, "id">): OpenThread => ({
  client_id: 1,
  status: "abierto",
  human_mode: false,
  label_ids: [],
  preview: null,
  unread: 0,
  agent_id: null,
  agent_control: null,
  customer_phone: "584121111111",
  wa_phone_number_id: null,
  last_message_at: null,
  updated_at: null,
  created_at: "2026-12-18T12:00:00Z",
  ...overrides,
});

describe("hilo de WhatsApp", () => {
  it("conserva el chat que ya está atendiendo cuando se indica", () => {
    const older = thread({ id: 10, last_message_at: "2026-12-18T12:00:00Z" });
    const newer = thread({ id: 20, last_message_at: "2026-12-18T18:00:00Z" });
    expect(pickThreadSurvivor([older, newer], 10)?.id).toBe(10);
  });

  it("si no hay preferencia, se queda con el chat de actividad más reciente", () => {
    const older = thread({ id: 10, last_message_at: "2026-12-18T12:00:00Z" });
    const newer = thread({ id: 20, last_message_at: "2026-12-18T18:00:00Z" });
    expect(pickThreadSurvivor([older, newer])?.id).toBe(20);
  });

  it("junta etiquetas, no leídos y el modo humano en el chat que sobrevive", () => {
    const survivor = thread({
      id: 20,
      label_ids: [5],
      unread: 1,
      human_mode: true,
      preview: "último",
      last_message_at: "2026-12-18T18:00:00Z",
    });
    const older = thread({
      id: 10,
      label_ids: [5, 8],
      unread: 2,
      human_mode: false,
      agent_id: 6,
      preview: "viejo",
      last_message_at: "2026-12-18T12:00:00Z",
    });

    const merged = mergeThreadState(survivor, [older]);
    expect(merged.label_ids.sort()).toEqual([5, 8]);
    expect(merged.unread).toBe(3);
    expect(merged.human_mode).toBe(true);
    expect(merged.agent_id).toBe(6);
    expect(merged.preview).toBe("último");
  });
});
