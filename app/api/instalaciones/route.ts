import { NextRequest, NextResponse } from "next/server";
import {
  createInstallationSchema,
  manageInstallationSchema,
} from "@/app/crm/_lib/installation-schema";
import { getSupabaseAdmin } from "@/app/api/crm/_lib/supabase-admin";
import {
  createInstallationOrder,
  deleteInstallationOrder,
  finalizeInstallationOrder,
  getInstallationOrderById,
  listInstallationOrders,
  stripMediaUrlsForList,
  updateInstallationOrder,
  type InstallationMediaInput,
  type InstallationOrderStatus,
  type UpsertInstallationOrderInput,
} from "@/lib/crm-installation-orders";
import {
  parseCoordsFromMapsUrl,
  resolveMapsUrl,
} from "@/lib/maps-link";

export const dynamic = "force-dynamic";

const resolveStatus = (input: {
  employeeId?: string | null;
  startAt?: string | null;
  endAt?: string | null;
  status?: InstallationOrderStatus | null;
}): InstallationOrderStatus => {
  if (input.status) return input.status;
  return input.employeeId && input.startAt && input.endAt
    ? "scheduled"
    : "open";
};

const resolveEmployee = async (employeeId?: string | null) => {
  if (!employeeId) return null;
  const supabase = getSupabaseAdmin();
  try {
    const { data: tech } = await supabase
      .from("crm_technicians")
      .select("*")
      .or(`employee_id.eq.${employeeId},id.eq.${employeeId}`)
      .maybeSingle();

    if (tech) {
      return {
        id: String(tech.employee_id || tech.id),
        name: String(tech.name),
        phone:
          (tech.phone_e164 as string | null) ||
          (tech.phone_last10 as string | null) ||
          null,
        phone_mobile:
          (tech.whatsapp_phone_e164 as string | null) ||
          (tech.whatsapp_phone_last10 as string | null) ||
          (tech.phone_e164 as string | null) ||
          null,
        document:
          (tech.document as string | null) ||
          (tech.document_last4 as string | null) ||
          null,
      };
    }
  } catch (error) {
    console.warn("[INSTALACIONES] resolve_technician_failed", error);
  }
  return null;
};

const toMediaInputs = (
  media:
    | Array<{ mediaUrl: string; mediaKind?: "facade" | "other"; sortOrder?: number }>
    | undefined,
): InstallationMediaInput[] =>
  (media || [])
    .map((item, index) => ({
      mediaUrl: item.mediaUrl,
      mediaKind: item.mediaKind || "facade",
      sortOrder: item.sortOrder ?? index,
    }))
    .filter((item) => item.mediaUrl.trim());

export async function GET(request: NextRequest) {
  try {
    const supabase = getSupabaseAdmin();
    const id = request.nextUrl.searchParams.get("id")?.trim();
    if (id) {
      const order = await getInstallationOrderById(supabase, id);
      if (!order) {
        return NextResponse.json(
          { error: "No existe esa orden de instalación" },
          { status: 404 },
        );
      }
      return NextResponse.json({ order });
    }

    const orders = await listInstallationOrders(supabase);
    return NextResponse.json({
      orders: orders.map((order) => stripMediaUrlsForList(order)),
    });
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "No se pudieron listar las órdenes de instalación";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const parsed = createInstallationSchema.safeParse(await request.json());
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || "Datos inválidos" },
        { status: 400 },
      );
    }

    const input = parsed.data;
    const employee = await resolveEmployee(input.employeeId);
    const coords = parseCoordsFromMapsUrl(input.mapsUrl);
    const latitude =
      input.latitude != null && Number.isFinite(input.latitude)
        ? Number(input.latitude)
        : coords?.latitude ?? null;
    const longitude =
      input.longitude != null && Number.isFinite(input.longitude)
        ? Number(input.longitude)
        : coords?.longitude ?? null;
    const mapsUrl = resolveMapsUrl({
      mapsUrl: input.mapsUrl,
      latitude,
      longitude,
    });

    const supabase = getSupabaseAdmin();
    let publicId: number | null = null;
    try {
      const { data: seqResult } = await supabase.rpc(
        "nextval_crm_installations_public_id",
      );
      if (typeof seqResult === "number" && seqResult > 0) {
        publicId = seqResult;
      }
    } catch {
      // Trigger de INSERT asignará public_id si el RPC no está disponible.
    }

    const payload: UpsertInstallationOrderInput = {
      publicId,
      contactName: input.contactName,
      contactPhone: input.contactPhone,
      contactDocument: input.contactDocument,
      contactEmail: input.contactEmail,
      crmClientId: input.crmClientId ?? null,
      conversationId: input.conversationId ?? null,
      addressText: input.addressText,
      mapsUrl,
      latitude,
      longitude,
      city: input.city,
      neighborhood: input.neighborhood,
      title: input.title?.trim() || "Instalación nueva",
      description: input.description,
      notes: input.notes,
      priority: input.priority || "medium",
      status: resolveStatus({
        employeeId: employee?.id || input.employeeId,
        startAt: input.startAt,
        endAt: input.endAt,
      }),
      employeeId: employee?.id ?? input.employeeId ?? null,
      employeeName: employee?.name ?? null,
      employeePhone: employee?.phone_mobile || employee?.phone || null,
      employeeDocument: employee?.document ?? null,
      windowStart: input.startAt ?? null,
      windowEnd: input.endAt ?? null,
    };

    const order = await createInstallationOrder(
      supabase,
      payload,
      toMediaInputs(input.media),
    );

    return NextResponse.json({ order });
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "No se pudo crear la orden de instalación";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function PUT(request: NextRequest) {
  try {
    const parsed = manageInstallationSchema.safeParse(await request.json());
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || "Datos inválidos" },
        { status: 400 },
      );
    }

    const supabase = getSupabaseAdmin();
    const existing = await getInstallationOrderById(supabase, parsed.data.id);
    if (!existing) {
      return NextResponse.json(
        { error: "No existe esa orden de instalación" },
        { status: 404 },
      );
    }

    if (parsed.data.action === "finalize") {
      const order = await finalizeInstallationOrder(supabase, {
        id: parsed.data.id,
        resolutionObservation: parsed.data.resolutionObservation,
        resolutionSolution: parsed.data.resolutionSolution,
      });
      return NextResponse.json({
        ok: true,
        action: "finalize",
        order: stripMediaUrlsForList(order),
      });
    }

    if (parsed.data.action === "delete") {
      await deleteInstallationOrder(supabase, parsed.data.id);
      return NextResponse.json({
        ok: true,
        action: "delete",
        id: parsed.data.id,
      });
    }

    if (parsed.data.action === "edit") {
      let employeePatch: Partial<UpsertInstallationOrderInput> = {};
      if (parsed.data.employeeId !== undefined) {
        if (
          parsed.data.employeeId &&
          parsed.data.employeeId !== existing.employeeId
        ) {
          const employee = await resolveEmployee(parsed.data.employeeId);
          if (employee) {
            employeePatch = {
              employeeId: employee.id,
              employeeName: employee.name,
              employeePhone: employee.phone_mobile || employee.phone,
              employeeDocument: employee.document,
            };
          }
        } else if (!parsed.data.employeeId) {
          employeePatch = {
            employeeId: null,
            employeeName: null,
            employeePhone: null,
            employeeDocument: null,
          };
        }
      }

      const coords = parseCoordsFromMapsUrl(parsed.data.mapsUrl);
      const mapsUrl = resolveMapsUrl({
        mapsUrl: parsed.data.mapsUrl,
        latitude: coords?.latitude ?? existing.latitude,
        longitude: coords?.longitude ?? existing.longitude,
      });

      const nextStatus =
        parsed.data.status ||
        resolveStatus({
          employeeId:
            employeePatch.employeeId !== undefined
              ? employeePatch.employeeId
              : existing.employeeId,
          startAt: parsed.data.windowStart ?? existing.windowStart,
          endAt: parsed.data.windowEnd ?? existing.windowEnd,
          status: existing.status === "done" || existing.status === "cancelled"
            ? existing.status
            : null,
        });

      const order = await updateInstallationOrder(
        supabase,
        parsed.data.id,
        {
          contactName: parsed.data.contactName,
          contactPhone: parsed.data.contactPhone,
          contactDocument: parsed.data.contactDocument,
          contactEmail: parsed.data.contactEmail,
          addressText: parsed.data.addressText,
          mapsUrl,
          latitude: coords?.latitude ?? existing.latitude,
          longitude: coords?.longitude ?? existing.longitude,
          city: parsed.data.city,
          neighborhood: parsed.data.neighborhood,
          title: parsed.data.title,
          description: parsed.data.description,
          notes: parsed.data.notes,
          priority: parsed.data.priority,
          windowStart: parsed.data.windowStart,
          windowEnd: parsed.data.windowEnd,
          status: nextStatus,
          ...employeePatch,
        },
        parsed.data.media !== undefined
          ? toMediaInputs(parsed.data.media)
          : undefined,
      );

      return NextResponse.json({
        ok: true,
        action: "edit",
        order,
      });
    }

    if (existing.status === "done" || existing.status === "cancelled") {
      return NextResponse.json(
        { error: "Esta orden ya está cerrada" },
        { status: 409 },
      );
    }

    const employee = await resolveEmployee(parsed.data.employeeId);
    if (!employee) {
      return NextResponse.json(
        { error: "No se encontró el técnico" },
        { status: 404 },
      );
    }

    const order = await updateInstallationOrder(supabase, parsed.data.id, {
      employeeId: employee.id,
      employeeName: employee.name,
      employeePhone: employee.phone_mobile || employee.phone,
      employeeDocument: employee.document,
      status:
        existing.windowStart && existing.windowEnd
          ? "scheduled"
          : existing.status,
    });

    return NextResponse.json({
      ok: true,
      action: "reassign",
      order: stripMediaUrlsForList(order),
    });
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "No se pudo actualizar la orden de instalación";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const id = request.nextUrl.searchParams.get("id")?.trim();
    if (!id) {
      return NextResponse.json({ error: "Falta id" }, { status: 400 });
    }
    const supabase = getSupabaseAdmin();
    await deleteInstallationOrder(supabase, id);
    return NextResponse.json({ ok: true, action: "delete", id });
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "No se pudo eliminar la orden de instalación";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
