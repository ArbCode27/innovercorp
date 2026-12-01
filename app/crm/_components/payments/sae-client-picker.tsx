"use client";

import { useEffect, useRef, useState } from "react";
import { CheckCircle2, Loader2, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SAE_IMPORT_FRANCHISE } from "@/lib/sae/contract";
import { CRM_SURFACES } from "../../_lib/crm-theme";

export type SaeClientPick = {
  abonadoId: string;
  nroContrato: string | null;
  cedula: string | null;
  nombre: string | null;
  estado: string | null;
  franquicia: string | null;
};

interface SaeClientPickerProps {
  agentId: number;
  value: SaeClientPick | null;
  onChange: (value: SaeClientPick | null) => void;
  seedCedula?: string | null;
}

type SearchRow = {
  abonadoId: string | null;
  nroContrato: string | null;
  cedula: string | null;
  estado: string | null;
  nombreAbonado: string | null;
  franquiciaNombre: string | null;
};

const toPick = (row: SearchRow): SaeClientPick | null => {
  const abonadoId = String(row.abonadoId || row.nroContrato || "").trim();
  if (!abonadoId) return null;
  return {
    abonadoId,
    nroContrato: row.nroContrato,
    cedula: row.cedula,
    nombre: row.nombreAbonado,
    estado: row.estado,
    franquicia: row.franquiciaNombre,
  };
};

export const SaeClientPicker = ({
  agentId,
  value,
  onChange,
  seedCedula,
}: SaeClientPickerProps) => {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SaeClientPick[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [error, setError] = useState("");
  const [isChanging, setIsChanging] = useState(false);
  const seeded = useRef(false);
  const contractLookup = useRef("");

  useEffect(() => {
    seeded.current = false;
    contractLookup.current = "";
    setIsChanging(false);
    setQuery("");
    setResults([]);
    setError("");
  }, [seedCedula, agentId]);

  const runSearch = async (raw: string, autoSingle: boolean) => {
    const trimmed = raw.trim();
    const digits = trimmed.replace(/\D/g, "");
    const letters = trimmed.replace(/[^A-Za-zÁÉÍÓÚÜÑáéíóúüñ]/g, "");
    const body: Record<string, string | number> = {
      agent_id: agentId,
      franquiciaNombre: SAE_IMPORT_FRANCHISE,
      limit: 20,
    };

    if (digits.length >= 4 && digits.length >= letters.length) {
      body.cedula = digits;
    } else if (letters.length >= 3) {
      body.nombre = trimmed;
    } else {
      setError("Escribe al menos 4 dígitos de cédula o 3 letras del nombre.");
      setResults([]);
      return;
    }

    setIsSearching(true);
    setError("");
    try {
      const response = await fetch("/api/crm/sae/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const payload = (await response.json()) as {
        error?: string;
        data?: SearchRow[];
      };
      if (!response.ok) throw new Error(payload.error || "No se pudo buscar en SAE");
      const picks = (payload.data || [])
        .map(toPick)
        .filter((item): item is SaeClientPick => Boolean(item));
      setResults(picks);
      if (autoSingle && picks.length === 1) {
        onChange(picks[0]);
        setIsChanging(false);
      } else if (!picks.length) {
        setError("No hay un abonado de CUA con ese dato.");
      }
    } catch (searchError) {
      setResults([]);
      setError(searchError instanceof Error ? searchError.message : "No se pudo buscar en SAE");
    } finally {
      setIsSearching(false);
    }
  };

  useEffect(() => {
    if (value) return;
    setIsChanging(false);
    setResults([]);
    setError("");
    setQuery("");
  }, [value]);

  useEffect(() => {
    const cedula = String(seedCedula || "").replace(/\D/g, "");
    if (seeded.current || value || cedula.length < 4) return;
    seeded.current = true;
    void runSearch(cedula, true);
  }, [seedCedula, value]);

  useEffect(() => {
    const cedula = String(value?.cedula || "").replace(/\D/g, "");
    if (!value?.abonadoId || value.nroContrato || cedula.length < 4) return;
    if (contractLookup.current === value.abonadoId) return;
    contractLookup.current = value.abonadoId;
    const abonadoId = value.abonadoId;

    void (async () => {
      try {
        const response = await fetch("/api/crm/sae/search", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            agent_id: agentId,
            franquiciaNombre: SAE_IMPORT_FRANCHISE,
            cedula,
            limit: 20,
          }),
        });
        const payload = (await response.json()) as { data?: SearchRow[] };
        if (!response.ok) return;
        const match = (payload.data || [])
          .map(toPick)
          .find((item) => item?.abonadoId === abonadoId && item.nroContrato);
        if (!match) return;
        onChange({
          ...value,
          nroContrato: match.nroContrato,
          estado: value.estado || match.estado,
          franquicia: value.franquicia || match.franquicia,
          nombre: value.nombre || match.nombre,
        });
      } catch {
        contractLookup.current = "";
      }
    })();
  }, [agentId, onChange, value]);

  const handleSearch = () => {
    void runSearch(query, false);
  };

  if (value && !isChanging) {
    return (
      <div className="flex items-start justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs">
        <div>
          <p className="flex items-center gap-1 font-medium text-emerald-800 dark:text-emerald-300">
            <CheckCircle2 className="size-3" aria-hidden="true" />
            Abonado SAE
          </p>
          <p className={`mt-1 font-semibold ${CRM_SURFACES.textPrimary}`}>
            {value.nombre || "Sin nombre"}
          </p>
          <p className={`font-mono ${CRM_SURFACES.textMuted}`}>
            {value.cedula ? `C.I. ${value.cedula}` : "Sin cédula"}
            {value.nroContrato ? ` · Contrato ${value.nroContrato}` : ""}
            {value.estado ? ` · ${value.estado}` : ""}
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 px-2 text-[11px]"
          onClick={() => {
            setIsChanging(true);
            setResults([]);
            setQuery(value.cedula || value.nombre || "");
          }}>
          Cambiar
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-2 rounded-xl border border-border/60 bg-muted/20 p-3">
      <Label htmlFor={`sae-client-search-${agentId}`} className="text-xs font-medium">
        Buscar abonado en SAE
      </Label>
      <div className="flex gap-2">
        <Input
          id={`sae-client-search-${agentId}`}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              handleSearch();
            }
          }}
          placeholder="Nombre o cédula"
          aria-label="Buscar abonado por nombre o cédula"
          className="h-9 text-sm"
        />
        <Button
          type="button"
          variant="secondary"
          className="shrink-0"
          disabled={isSearching}
          onClick={handleSearch}
          aria-label="Buscar abonado">
          {isSearching ? <Loader2 className="size-4 animate-spin" /> : <Search className="size-4" />}
        </Button>
      </div>
      {error ? <p className="text-[11px] text-amber-700 dark:text-amber-300">{error}</p> : null}
      {results.length ? (
        <ul className="max-h-40 space-y-1 overflow-y-auto" aria-label="Resultados de SAE">
          {results.map((item) => (
            <li key={`${item.abonadoId}-${item.nroContrato || ""}`}>
              <button
                type="button"
                className="w-full rounded-lg border border-border/60 px-2.5 py-2 text-left text-xs hover:bg-muted"
                onClick={() => {
                  onChange(item);
                  setIsChanging(false);
                  setResults([]);
                }}>
                <span className={`block font-medium ${CRM_SURFACES.textPrimary}`}>
                  {item.nombre || "Sin nombre"}
                </span>
                <span className={`font-mono ${CRM_SURFACES.textMuted}`}>
                  {item.cedula || "Sin cédula"}
                  {item.nroContrato ? ` · ${item.nroContrato}` : ""}
                  {item.estado ? ` · ${item.estado}` : ""}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {value ? (
        <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-[11px]" onClick={() => setIsChanging(false)}>
          Volver al abonado elegido
        </Button>
      ) : null}
    </div>
  );
};
