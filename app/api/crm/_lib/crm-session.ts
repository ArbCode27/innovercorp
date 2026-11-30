import { NextRequest, NextResponse } from "next/server";
import { isAdminRole } from "@/app/crm/_lib/agent-role-utils";
import { resolveRootOrganizationId } from "@/lib/sae/store";
import { getSupabaseAdmin } from "./supabase-admin";

export const readAgentId = (request: NextRequest, body?: unknown) => {
  const bodyId =
    body && typeof body === "object" && "agent_id" in body
      ? Number((body as { agent_id?: unknown }).agent_id)
      : Number.NaN;
  const queryId = Number(new URL(request.url).searchParams.get("agent_id"));
  const headerId = Number(request.headers.get("x-agent-id"));
  return (
    [bodyId, queryId, headerId].find(
      (value) => Number.isInteger(value) && value > 0,
    ) ?? null
  );
};

export const requireCrmSession = async (
  request: NextRequest,
  options?: { admin?: boolean; body?: unknown; adminMessage?: string },
) => {
  const agentId = readAgentId(request, options?.body);
  if (!agentId) {
    return {
      error: NextResponse.json(
        { error: "Sesión del CRM requerida" },
        { status: 401 },
      ),
    } as const;
  }

  let supabase: ReturnType<typeof getSupabaseAdmin>;
  try {
    supabase = getSupabaseAdmin();
  } catch {
    return {
      error: NextResponse.json(
        { error: "Supabase no está configurado en el servidor" },
        { status: 503 },
      ),
    } as const;
  }

  const { data: agent, error } = await supabase
    .from("agents")
    .select("id, role, name, organization_id")
    .eq("id", agentId)
    .maybeSingle<{
      id: number;
      role: string | null;
      name: string | null;
      organization_id: string | null;
    }>();

  if (error) {
    return {
      error: NextResponse.json(
        { error: "No se pudo validar el agente" },
        { status: 500 },
      ),
    } as const;
  }

  if (!agent) {
    return {
      error: NextResponse.json({ error: "Agente no encontrado" }, { status: 404 }),
    } as const;
  }

  if (options?.admin && !isAdminRole(agent.role)) {
    return {
      error: NextResponse.json(
        {
          error:
            options.adminMessage || "Solo un administrador puede hacer esta acción",
        },
        { status: 403 },
      ),
    } as const;
  }

  const organizationId = agent.organization_id
    ? String(agent.organization_id)
    : await resolveRootOrganizationId(supabase);

  if (!organizationId) {
    return {
      error: NextResponse.json(
        { error: "No hay una organización para esta sesión" },
        { status: 409 },
      ),
    } as const;
  }

  return { supabase, agent, organizationId } as const;
};
