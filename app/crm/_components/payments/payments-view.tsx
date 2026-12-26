"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { FileSpreadsheet, HandCoins, Landmark, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { CRM_SURFACES } from "../../_lib/crm-theme";
import type {
  CrmPayment,
  CrmPaymentBankStat,
  CrmPaymentStatus,
  CrmPaymentStatusCounts,
} from "../../_lib/payments";
import {
  canRejectPayment,
  formatPaymentField,
  isPaymentReadyForApproval,
  isPaymentReadyForManualApproval,
  normalizeReceptorBank,
} from "../../_lib/payments";
import { roundMoney } from "../../_lib/payment-amount-compare";
import type { Agent, Client } from "../../_lib/types";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { LoadingState } from "../shared/loading-state";
import { BulkActionsBar } from "../shared/bulk-actions-bar";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { PaymentsBankCards } from "./payments-bank-cards";
import { PaymentsExportDialog } from "./payments-export-dialog";
import {
  isFalseAlreadyRegisteredConciliado,
  readSaePaymentSnapshot,
  type SaeStage,
} from "@/lib/sae/contract";
import type { StatementPreview } from "../../_lib/bank-statement";
import {
  formatSaeReconcileErrorDetail,
  isPaymentReadyToReconcile,
  paymentApprovalNoticeMessage,
  postApprovePayment,
  postSaeReconcile,
  SaeReconcileClientError,
} from "../../_lib/reconcile-payment";
import { expiredPromiseBannerText } from "@/lib/smartolt/coverage";
import { PaymentPromisesPanel } from "./payment-promises-panel";
import { BankStatementReconcileDialog } from "./bank-statement-reconcile-dialog";
import {
  ReconcileProgressDialog,
  type ReconcileProgressItem,
} from "./reconcile-progress-dialog";
import { SaeAccountSelect } from "./sae-account-select";
import { CreatePaymentDialog } from "./create-payment-dialog";
import { EditPaymentDialog } from "./edit-payment-dialog";
import {
  PaymentsFilters,
  PaymentsPagination,
  type PaymentDateType,
  type PaymentsDateRange,
} from "./payments-filters";
import { PaymentsStats } from "./payments-stats";
import { PaymentsTable } from "./payments-table";

const PAGE_SIZE = 25;
const SEARCH_DEBOUNCE_MS = 300;

const toCaracasIsoDate = (date: Date) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Caracas",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);

const todayIso = () => toCaracasIsoDate(new Date());

const EMPTY_COUNTS: CrmPaymentStatusCounts = {
  RECIBIDO: 0,
  EN_PROCESO: 0,
  APROBADO: 0,
  RECHAZADO: 0,
  DUPLICADO: 0,
  ERROR: 0,
};

const DEFAULT_DATE_RANGE = (): PaymentsDateRange => {
  const today = todayIso();
  return { from: today, to: today };
};

export type PaymentReviewedPayload = {
  conversationId: number;
  agentId: number;
  action: "approve" | "reject" | "approve_manual";
  assigned: boolean;
};

interface PaymentsViewProps {
  currentAgent?: Pick<Agent, "id" | "name"> | null;
  clients?: Client[];
  onOpenClientChat?: (conversationId: number) => void;
  /** After approve/reject: sync inbox assignment locally (no full CRM reload). */
  onPaymentReviewed?: (payload: PaymentReviewedPayload) => void | Promise<void>;
}

export const PaymentsView = ({
  currentAgent,
  clients = [],
  onOpenClientChat,
  onPaymentReviewed,
}: PaymentsViewProps) => {
  const clientsById = useMemo(() => {
    const map = new Map<number, Client>();
    for (const client of clients) map.set(client.id, client);
    return map;
  }, [clients]);
  const [section, setSection] = useState<"pagos" | "promesas">("pagos");
  const [promiseStatusFilter, setPromiseStatusFilter] = useState("all");
  const [expiredPromiseCount, setExpiredPromiseCount] = useState(0);
  const [searchTerm, setSearchTerm] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [dateRange, setDateRange] = useState<PaymentsDateRange>(DEFAULT_DATE_RANGE);
  const [dateType, setDateType] = useState<PaymentDateType>("payment");
  const [status, setStatus] = useState<CrmPaymentStatus | "all">("EN_PROCESO");
  const [saeStage, setSaeStage] = useState<SaeStage | "all">("pendiente_conciliar");
  const [bank, setBank] = useState("all");
  const [page, setPage] = useState(1);
  const [payments, setPayments] = useState<CrmPayment[]>([]);
  const [banks, setBanks] = useState<string[]>([]);
  const [bankStats, setBankStats] = useState<CrmPaymentBankStat[]>([]);
  const [counts, setCounts] = useState<CrmPaymentStatusCounts>(EMPTY_COUNTS);
  const [total, setTotal] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [isExportDialogOpen, setIsExportDialogOpen] = useState(false);
  const [isCreatePaymentOpen, setIsCreatePaymentOpen] = useState(false);
  const [editingPayment, setEditingPayment] = useState<CrmPayment | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [isStatementOpen, setIsStatementOpen] = useState(false);
  const [isReconciling, setIsReconciling] = useState(false);
  const [isBulkProcessing, setIsBulkProcessing] = useState(false);
  const [bulkConfirm, setBulkConfirm] = useState<
    "approve" | "approve_manual" | "reject" | null
  >(null);
  const [progressOpen, setProgressOpen] = useState(false);
  const [progressRunning, setProgressRunning] = useState(false);
  const [progressItems, setProgressItems] = useState<ReconcileProgressItem[]>([]);
  const [approveAccountPayment, setApproveAccountPayment] = useState<CrmPayment | null>(null);
  const [approveAccountId, setApproveAccountId] = useState("");
  const reconcilingRef = useRef(false);
  const [, startTransition] = useTransition();

  const handlePaymentCreated = (newPayment: CrmPayment) => {
    setPayments((current) => [newPayment, ...current]);
    setTotal((current) => current + 1);
    const statusKey = newPayment.status;
    setCounts((current) => ({
      ...current,
      [statusKey]: (current[statusKey] || 0) + 1,
    }));
    void loadPayments("refresh");
    void refreshExpiredPromiseCount();
  };

  const handleSaePaymentUpdated = (updatedPayment: CrmPayment) => {
    const stage = readSaePaymentSnapshot(updatedPayment.receipt_metadata).stage;
    const stays = saeStage === "all" || stage === saeStage;
    setPayments((current) =>
      current.flatMap((payment) => {
        if (payment.id !== updatedPayment.id) return [payment];
        return stays ? [{ ...payment, ...updatedPayment }] : [];
      }),
    );
    if (!stays) setTotal((count) => Math.max(0, count - 1));
  };

  const handlePaymentUpdated = (updatedPayment: CrmPayment) => {
    const previous = payments.find((p) => p.id === updatedPayment.id);
    applyLocalPaymentUpdate(previous, updatedPayment);
    toast.success("Pago actualizado con éxito");
  };

  useEffect(() => {
    const timeoutId = window.setTimeout(() => {
      setDebouncedSearch(searchTerm.trim());
      setPage(1);
    }, SEARCH_DEBOUNCE_MS);

    return () => window.clearTimeout(timeoutId);
  }, [searchTerm]);

  useEffect(() => {
    setSelectedIds([]);
  }, [page, debouncedSearch, dateRange.from, dateRange.to, dateType, status, saeStage, bank]);

  const loadPayments = useCallback(
    async (mode: "initial" | "refresh" = "initial") => {
      if (mode === "refresh") setIsRefreshing(true);
      else setIsLoading(true);

      try {
        const params = new URLSearchParams();
        if (debouncedSearch) {
          params.set("q", debouncedSearch);
        } else {
          if (dateRange.from) params.set("from", dateRange.from);
          if (dateRange.to) params.set("to", dateRange.to);
          params.set("date_type", dateType);
        }
        if (status !== "all") params.set("status", status);
        if (saeStage !== "all") params.set("sae_stage", saeStage);
        if (bank !== "all") params.set("bank", bank);
        params.set("limit", String(PAGE_SIZE));
        params.set("offset", String((Math.max(page, 1) - 1) * PAGE_SIZE));
        if (currentAgent?.id) params.set("agent_id", String(currentAgent.id));

        const response = await fetch(`/api/crm/payments?${params.toString()}`);
        const payload = (await response.json()) as {
          ok?: boolean;
          error?: string;
          payments?: CrmPayment[];
          total?: number;
          counts?: CrmPaymentStatusCounts;
          banks?: string[];
          bankStats?: CrmPaymentBankStat[];
          expiredPromiseCount?: number;
        };

        if (!response.ok || !payload.ok) {
          throw new Error(payload.error || "No se pudieron cargar los pagos");
        }

        const nextTotal = payload.total ?? 0;
        const maxPage = Math.max(1, Math.ceil(nextTotal / PAGE_SIZE));
        if (page > maxPage) {
          setPage(maxPage);
        }

        setPayments(payload.payments || []);
        setTotal(nextTotal);
        setCounts(payload.counts || EMPTY_COUNTS);
        setBanks(payload.banks || []);
        setBankStats(payload.bankStats || []);
        setExpiredPromiseCount(Number(payload.expiredPromiseCount) || 0);
        setError(null);
      } catch (loadError) {
        setError(
          loadError instanceof Error
            ? loadError.message
            : "No se pudieron cargar los pagos",
        );
      } finally {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    },
    [bank, currentAgent?.id, dateRange.from, dateRange.to, dateType, debouncedSearch, page, saeStage, status],
  );

  const refreshExpiredPromiseCount = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      params.set("limit", "1");
      params.set("offset", "0");
      if (currentAgent?.id) params.set("agent_id", String(currentAgent.id));
      const response = await fetch(`/api/crm/payments?${params.toString()}`);
      const payload = (await response.json()) as { expiredPromiseCount?: number };
      if (!response.ok) return;
      setExpiredPromiseCount(Number(payload.expiredPromiseCount) || 0);
    } catch {
      // El aviso se actualizará en el próximo listado de pagos.
    }
  }, [currentAgent?.id]);

  const handleOpenExpiredPromises = () => {
    setPromiseStatusFilter("expired");
    setSection("promesas");
  };

  useEffect(() => {
    void loadPayments();
  }, [loadPayments]);

  const handleClearFilters = () => {
    setSearchTerm("");
    setDebouncedSearch("");
    setDateRange(DEFAULT_DATE_RANGE());
    setDateType("payment");
    setStatus("EN_PROCESO");
    setSaeStage("pendiente_conciliar");
    setBank("all");
    setPage(1);
  };

  const handleDateRangeChange = (value: PaymentsDateRange) => {
    setDateRange(value);
    setPage(1);
  };

  const handleDateTypeChange = (value: PaymentDateType) => {
    setDateType(value);
    setPage(1);
    if (value === "approval" && status !== "APROBADO") {
      setStatus("APROBADO");
    }
  };

  const handleStatusChange = (value: CrmPaymentStatus | "all") => {
    setStatus(value);
    setPage(1);
  };

  const handleSaeStageChange = (value: SaeStage | "all") => {
    setSaeStage(value);
    setPage(1);
  };

  const handleBankChange = (value: string) => {
    setBank(value);
    setPage(1);
  };

  const handleBankCardClick = (clickedBank: string) => {
    setBank((current) => (current === clickedBank ? "all" : clickedBank));
    setPage(1);
  };

  /** Local list/stats update — no full refetch after approve/reject. */
  const applyLocalPaymentUpdate = (
    previous: CrmPayment | undefined,
    nextPayment: CrmPayment,
  ) => {
    const previousStatus = previous?.status;
    const nextStatus = nextPayment.status;

    if (previousStatus && previousStatus !== nextStatus) {
      setCounts((current) => ({
        ...current,
        [previousStatus]: Math.max(0, (current[previousStatus] || 0) - 1),
        [nextStatus]: (current[nextStatus] || 0) + 1,
      }));

      const rawBank = nextPayment.bank || previous?.bank;
      const bankName = normalizeReceptorBank(rawBank);
      const amount = Number(nextPayment.amount ?? previous?.amount ?? 0);
      const validAmount = Number.isFinite(amount) && amount > 0 ? amount : 0;

      if (bankName && validAmount > 0) {
        setBankStats((current) =>
          current.map((stat) => {
            if (stat.bank !== bankName) return stat;
            let approvedDelta = 0;
            let inProcessDelta = 0;

            if (previousStatus === "APROBADO") approvedDelta -= 1;
            else if (previousStatus === "EN_PROCESO" || previousStatus === "RECIBIDO") inProcessDelta -= 1;

            if (nextStatus === "APROBADO") approvedDelta += 1;
            else if (nextStatus === "EN_PROCESO" || nextStatus === "RECIBIDO") inProcessDelta += 1;

            return {
              ...stat,
              approvedCount: Math.max(0, stat.approvedCount + approvedDelta),
              approvedAmount: roundMoney(
                Math.max(0, stat.approvedAmount + approvedDelta * validAmount),
              ),
              inProcessCount: Math.max(0, stat.inProcessCount + inProcessDelta),
              inProcessAmount: roundMoney(
                Math.max(0, stat.inProcessAmount + inProcessDelta * validAmount),
              ),
            };
          }),
        );
      }
    }

    const matchesStatusFilter = status === "all" || status === nextStatus;

    if (!matchesStatusFilter) {
      setPayments((current) =>
        current.filter((payment) => payment.id !== nextPayment.id),
      );
      setTotal((current) => Math.max(0, current - 1));
      return;
    }

    setPayments((current) => {
      const exists = current.some((payment) => payment.id === nextPayment.id);
      if (!exists) return [nextPayment, ...current];
      return current.map((payment) =>
        payment.id === nextPayment.id ? nextPayment : payment,
      );
    });
  };

  /** After optimistic status change, only patch row fields — avoid double count/total. */
  const reconcilePaymentRow = (nextPayment: CrmPayment) => {
    setPayments((current) => {
      if (!current.some((payment) => payment.id === nextPayment.id)) {
        return current;
      }
      return current.map((payment) =>
        payment.id === nextPayment.id ? { ...payment, ...nextPayment } : payment,
      );
    });
  };

  const handlePaymentAction = async (
    paymentId: string,
    action: "approve" | "reject" | "approve_manual",
    options?: { quiet?: boolean },
  ) => {
    if (!currentAgent?.id) {
      setError("Debes iniciar sesión como asesor para gestionar pagos");
      toast.error("Sesión de asesor requerida");
      return false;
    }

    const paymentBeforeAction = payments.find((item) => item.id === paymentId);
    if (!paymentBeforeAction) {
      toast.error("No se encontró el pago en la lista");
      return false;
    }

    const snapshot = {
      payments,
      counts,
      bankStats,
      total,
    };

    const isApproval = action === "approve" || action === "approve_manual";
    const optimisticStatus: CrmPaymentStatus = isApproval
      ? "APROBADO"
      : "RECHAZADO";
    const nowIso = new Date().toISOString();
    const optimisticPayment: CrmPayment = {
      ...paymentBeforeAction,
      status: optimisticStatus,
      approved_at: isApproval ? nowIso : null,
      receipt_metadata: {
        ...(paymentBeforeAction.receipt_metadata || {}),
        ...(isApproval ? { approved_at: nowIso } : {}),
      },
      error_message: null,
      updated_at: nowIso,
    };

    setUpdatingId(paymentId);
    setError(null);
    startTransition(() => {
      applyLocalPaymentUpdate(paymentBeforeAction, optimisticPayment);
    });

    try {
      const response = await fetch("/api/crm/payments", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: paymentId,
          action,
          agent_id: currentAgent.id,
        }),
      });
      const payload = (await response.json()) as {
        ok?: boolean;
        error?: string;
        payment?: CrmPayment;
        client_notified?: boolean;
        notification_skipped?: string | null;
        conversation_id?: number | null;
        assigned?: boolean;
        assigned_agent_id?: number | null;
        assign_skip_reason?: string | null;
      };

      if (!response.ok || !payload.ok || !payload.payment) {
        throw new Error(payload.error || "No se pudo actualizar el estado");
      }

      const resolvedConversationId = Number(
        payload.conversation_id ??
          payload.payment.conversation_id ??
          paymentBeforeAction.conversation_id,
      );
      const conversationId =
        Number.isFinite(resolvedConversationId) && resolvedConversationId > 0
          ? resolvedConversationId
          : null;

      const nextPayment: CrmPayment = {
        ...payload.payment,
        conversation_id:
          conversationId ?? payload.payment.conversation_id ?? null,
        client_name:
          payload.payment.client_name ||
          paymentBeforeAction.client_name ||
          null,
        phone_id:
          payload.payment.phone_id || paymentBeforeAction.phone_id || null,
        latest_invoice_date:
          payload.payment.latest_invoice_date ??
          paymentBeforeAction.latest_invoice_date ??
          null,
        expected_amount:
          payload.payment.expected_amount ??
          paymentBeforeAction.expected_amount ??
          null,
        plan_amount:
          payload.payment.plan_amount ??
          paymentBeforeAction.plan_amount ??
          null,
      };

      startTransition(() => {
        if (nextPayment.status === optimisticStatus) {
          reconcilePaymentRow(nextPayment);
        } else {
          applyLocalPaymentUpdate(optimisticPayment, nextPayment);
        }
      });

      if (conversationId) {
        void Promise.resolve(
          onPaymentReviewed?.({
            conversationId,
            agentId: currentAgent.id,
            action,
            assigned: Boolean(payload.assigned),
          }),
        ).catch((reviewError) => {
          console.warn("[PAYMENTS] onPaymentReviewed_failed", reviewError);
        });

        if (!payload.assigned) {
          toast.warning(
            "El pago se actualizó, pero no se pudo asignar el chat automáticamente",
          );
        }
      }

      if (
        isApproval &&
        !payload.client_notified &&
        payload.notification_skipped &&
        payload.notification_skipped !== "already_sent"
      ) {
        const notice = paymentApprovalNoticeMessage({
          clientNotified: false,
          notificationSkipped: payload.notification_skipped,
        });
        if (notice) toast.warning(notice);
      }

      void refreshExpiredPromiseCount();
      if (options?.quiet) return true;

      if (action === "approve_manual" || action === "approve") {
        toast.success(
          payload.client_notified
            ? `Pago de ${formatPaymentField(nextPayment.client_name)} aprobado y confirmado al cliente`
            : `Pago de ${formatPaymentField(nextPayment.client_name)} aprobado`,
        );
      } else {
        toast.success(
          payload.assigned
            ? "Pago rechazado y chat asignado a ti"
            : "Pago rechazado",
        );
      }
      return true;
    } catch (updateError) {
      startTransition(() => {
        setPayments(snapshot.payments);
        setCounts(snapshot.counts);
        setBankStats(snapshot.bankStats);
        setTotal(snapshot.total);
      });
      const message =
        updateError instanceof Error
          ? updateError.message
          : "No se pudo actualizar el estado";
      setError(message);
      toast.error(message);
      return false;
    } finally {
      setUpdatingId(null);
    }
  };

  const handleApproveManual = (paymentId: string) => {
    void handlePaymentAction(paymentId, "approve_manual");
  };

  const handleReject = (paymentId: string) => {
    void handlePaymentAction(paymentId, "reject");
  };

  const runReconcileBatch = async (
    jobs: Array<{
      id: string;
      idCuba: string;
      clientName: string;
      reference: string;
      bank: string;
    }>,
  ) => {
    if (!currentAgent?.id || reconcilingRef.current || !jobs.length) return;
    const showProgress = jobs.length >= 2;
    reconcilingRef.current = true;
    setIsReconciling(true);
    if (showProgress) {
      setUpdatingId("batch");
      setProgressItems(
        jobs.map((job) => ({
          id: job.id,
          clientName: job.clientName,
          reference: job.reference,
          bank: job.bank,
          status: "pending",
          message: null,
          detail: null,
        })),
      );
      setProgressRunning(true);
      setProgressOpen(true);
    } else {
      setUpdatingId(jobs[0]?.id || null);
    }

    const succeeded = new Set<string>();
    const knownPayments = new Map(payments.map((payment) => [payment.id, payment]));
    try {
      for (const job of jobs) {
        if (showProgress) {
          setProgressItems((current) =>
            current.map((item) =>
              item.id === job.id
                ? { ...item, status: "running", message: null, detail: null }
                : item,
            ),
          );
        }
        let reconciledPayment: CrmPayment | null = null;
        try {
          const reconciled = await postSaeReconcile({
            paymentId: job.id,
            agentId: currentAgent.id,
            idCuba: job.idCuba,
          });
          reconciledPayment = reconciled.payment;
          const approved = await postApprovePayment({
            paymentId: job.id,
            agentId: currentAgent.id,
          });
          const previous = knownPayments.get(job.id);
          const nextPayment: CrmPayment = {
            ...(previous || reconciled.payment),
            ...reconciled.payment,
            ...approved.payment,
            receipt_metadata:
              approved.payment.receipt_metadata ||
              reconciled.payment.receipt_metadata,
          };
          if (previous) {
            applyLocalPaymentUpdate(previous, nextPayment);
            const stage = readSaePaymentSnapshot(nextPayment.receipt_metadata).stage;
            const hiddenByStatus = status !== "all" && nextPayment.status !== status;
            const hiddenByStage = saeStage !== "all" && stage !== saeStage;
            if (!hiddenByStatus && hiddenByStage) {
              setPayments((current) =>
                current.filter((payment) => payment.id !== nextPayment.id),
              );
              setTotal((count) => Math.max(0, count - 1));
            }
          } else {
            handleSaePaymentUpdated(nextPayment);
          }
          knownPayments.set(job.id, nextPayment);
          succeeded.add(job.id);
          const notice = paymentApprovalNoticeMessage(approved) || "";
          if (showProgress) {
            setProgressItems((current) =>
              current.map((item) =>
                item.id === job.id
                  ? {
                      ...item,
                      status: "ok",
                      message: notice,
                      detail: null,
                    }
                  : item,
              ),
            );
          } else if (approved.clientNotified) {
            toast.success(
              `Pago de ${formatPaymentField(job.clientName)} conciliado y confirmado al cliente`,
              notice ? { description: notice } : undefined,
            );
          } else if (notice) {
            toast.warning(`Pago de ${formatPaymentField(job.clientName)} conciliado y aprobado`, {
              description: notice,
            });
          } else {
            toast.success(
              `Pago de ${formatPaymentField(job.clientName)} conciliado y aprobado`,
            );
          }
        } catch (reconcileError) {
          if (reconciledPayment) {
            handleSaePaymentUpdated(reconciledPayment);
          }
          const message = reconciledPayment
            ? "Conciliado en SAE, pero no se pudo aprobar ni enviar la confirmación"
            : reconcileError instanceof SaeReconcileClientError
              ? reconcileError.message
              : reconcileError instanceof Error
                ? reconcileError.message
                : "No se pudo conciliar en SAE";
          const detail = reconciledPayment
            ? reconcileError instanceof Error
              ? reconcileError.message
              : message
            : formatSaeReconcileErrorDetail(reconcileError);
          if (showProgress) {
            setProgressItems((current) =>
              current.map((item) =>
                item.id === job.id
                  ? { ...item, status: "error", message, detail }
                  : item,
              ),
            );
          } else {
            toast.error(detail);
          }
        }
      }
    } finally {
      setSelectedIds((current) => current.filter((id) => !succeeded.has(id)));
      setProgressRunning(false);
      setIsReconciling(false);
      reconcilingRef.current = false;
      setUpdatingId(null);
      void refreshExpiredPromiseCount();
    }
  };

  const finishApprove = async (payment: CrmPayment, idCuba: string) => {
    if (!currentAgent?.id) {
      toast.error("Sesión de asesor requerida");
      return;
    }
    if (reconcilingRef.current) return;

    reconcilingRef.current = true;
    setUpdatingId(payment.id);
    try {
      const reconciled = await postSaeReconcile({
        paymentId: payment.id,
        agentId: currentAgent.id,
        idCuba,
      });
      handleSaePaymentUpdated(reconciled.payment);
      const approved = await handlePaymentAction(payment.id, "approve", { quiet: true });
      if (!approved) return;
      toast.success(
        `Pago de ${formatPaymentField(payment.client_name)} conciliado y aprobado`,
      );
      setApproveAccountPayment(null);
    } catch (reconcileError) {
      toast.error(formatSaeReconcileErrorDetail(reconcileError));
    } finally {
      reconcilingRef.current = false;
      setUpdatingId(null);
    }
  };

  const handleApprove = (paymentId: string) => {
    if (!currentAgent?.id) {
      toast.error("Sesión de asesor requerida");
      return;
    }
    const payment = payments.find((item) => item.id === paymentId);
    if (!payment) {
      toast.error("No se encontró el pago en la lista");
      return;
    }

    const snapshot = readSaePaymentSnapshot(payment.receipt_metadata);
    if (
      snapshot.conciliado_at &&
      !isFalseAlreadyRegisteredConciliado(payment.receipt_metadata)
    ) {
      void handlePaymentAction(paymentId, "approve");
      return;
    }
    // Legado /reportes: no se puede conciliar por API; solo aprobar en CRM.
    if (snapshot.registro_at) {
      toast.message("Conciliación SAE legado", {
        description: "Este pago ya fue enviado con el registro antiguo. Aprueba en CRM y concilia en SAE si aplica.",
      });
      void handlePaymentAction(paymentId, "approve");
      return;
    }
    if (!snapshot.id_cuba) {
      setApproveAccountId("");
      setApproveAccountPayment(payment);
      return;
    }
    void finishApprove(payment, snapshot.id_cuba);
  };

  const handleTogglePayment = (paymentId: string, checked: boolean) => {
    setSelectedIds((current) => {
      if (checked) return current.includes(paymentId) ? current : [...current, paymentId];
      return current.filter((id) => id !== paymentId);
    });
  };

  const handleTogglePage = (paymentIds: string[], checked: boolean) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      for (const id of paymentIds) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return [...next];
    });
  };

  const selectedPayments = payments.filter((payment) =>
    selectedIds.includes(payment.id),
  );

  const handleBulkReview = async (
    action: "approve" | "approve_manual" | "reject",
  ) => {
    if (!currentAgent?.id || isBulkProcessing || isReconciling) return;

    const targets = selectedPayments.filter((payment) => {
      if (action === "reject") return canRejectPayment(payment);
      if (action === "approve_manual") {
        return isPaymentReadyForManualApproval(payment);
      }
      return isPaymentReadyForApproval(payment);
    });

    if (!targets.length) {
      toast.error("Ningún pago seleccionado admite esta acción");
      setBulkConfirm(null);
      return;
    }

    setIsBulkProcessing(true);
    let succeeded = 0;
    let failed = 0;
    let skipped = selectedPayments.length - targets.length;

    try {
      for (const payment of targets) {
        try {
          if (action !== "approve") {
            const ok = await handlePaymentAction(payment.id, action, {
              quiet: true,
            });
            if (ok) succeeded += 1;
            else failed += 1;
            continue;
          }

          const snapshot = readSaePaymentSnapshot(payment.receipt_metadata);
          const alreadyConciliated =
            Boolean(snapshot.conciliado_at) &&
            !isFalseAlreadyRegisteredConciliado(payment.receipt_metadata);

          if (alreadyConciliated || snapshot.registro_at) {
            const ok = await handlePaymentAction(payment.id, "approve", {
              quiet: true,
            });
            if (ok) succeeded += 1;
            else failed += 1;
            continue;
          }

          if (!snapshot.id_cuba) {
            skipped += 1;
            continue;
          }

          const reconciled = await postSaeReconcile({
            paymentId: payment.id,
            agentId: currentAgent.id,
            idCuba: snapshot.id_cuba,
          });
          handleSaePaymentUpdated(reconciled.payment);
          const ok = await handlePaymentAction(payment.id, "approve", {
            quiet: true,
          });
          if (ok) succeeded += 1;
          else failed += 1;
        } catch {
          failed += 1;
        }
      }
    } finally {
      setIsBulkProcessing(false);
      setBulkConfirm(null);
      setSelectedIds([]);
      void refreshExpiredPromiseCount();
    }

    if (succeeded) {
      toast.success(
        succeeded === 1
          ? "1 pago actualizado"
          : `${succeeded} pagos actualizados`,
      );
    }
    if (skipped) {
      toast.message(
        skipped === 1
          ? "1 pago se omitió porque no admite esta acción o le falta cuenta SAE"
          : `${skipped} pagos se omitieron porque no admiten esta acción o les falta cuenta SAE`,
      );
    }
    if (failed) {
      toast.error(
        failed === 1
          ? "No se pudo actualizar 1 pago"
          : `No se pudieron actualizar ${failed} pagos`,
      );
    }
  };

  const handleReconcileSelected = () => {
    const jobs = payments
      .filter((payment) => selectedIds.includes(payment.id) && isPaymentReadyToReconcile(payment))
      .map((payment) => ({
        id: payment.id,
        idCuba: readSaePaymentSnapshot(payment.receipt_metadata).id_cuba || "",
        clientName: formatPaymentField(payment.client_name),
        reference: formatPaymentField(payment.transaction_code),
        bank: formatPaymentField(payment.bank),
      }))
      .filter((job) => job.idCuba);

    if (!jobs.length) {
      toast.error("Ningún pago seleccionado se puede conciliar");
      return;
    }
    void runReconcileBatch(jobs);
  };

  const handleStatementReconcile = (preview: StatementPreview) => {
    void runReconcileBatch(
      preview.ready.map((item) => ({
        id: item.paymentId,
        idCuba: item.idCuba,
        clientName: item.clientName,
        reference: item.reference,
        bank: item.bank,
      })),
    );
  };

  return (
    <div className={`crm-scrollbar min-h-0 flex-1 overflow-y-auto p-4 md:p-6`}>
      <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2
            className={`text-xl font-semibold md:text-2xl ${CRM_SURFACES.textPrimary}`}>
            Pagos
          </h2>
          <p className={`text-sm ${CRM_SURFACES.textMuted}`}>
            {section === "promesas"
              ? "Habilitación temporal de 48 horas al registrar un pago que cubre la mensualidad. Al vencer, el corte es manual."
              : "Bandeja de comprobantes: entran al registrarlos y se completan con la extracción"}
          </p>
          <div className="mt-3 flex gap-2" role="tablist" aria-label="Sección de pagos">
            <Button
              type="button"
              role="tab"
              aria-selected={section === "pagos"}
              variant={section === "pagos" ? "default" : "outline"}
              onClick={() => setSection("pagos")}>
              Pagos
            </Button>
            <Button
              type="button"
              role="tab"
              aria-selected={section === "promesas"}
              variant={section === "promesas" ? "default" : "outline"}
              onClick={() => {
                setPromiseStatusFilter("all");
                setSection("promesas");
              }}>
              Promesas
            </Button>
          </div>
        </div>
        <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
          {currentAgent ? (
            <Button
              type="button"
              onClick={() => setIsCreatePaymentOpen(true)}
              className="w-full cursor-pointer gap-2 bg-emerald-600 text-white hover:bg-emerald-700 dark:bg-emerald-600 dark:hover:bg-emerald-700 sm:w-auto"
              aria-label="Registrar pago manual">
              <HandCoins className="size-4" aria-hidden="true" />
              Registrar pago manual
            </Button>
          ) : null}

          <Button
            type="button"
            variant="outline"
            onClick={() => setIsStatementOpen(true)}
            disabled={!currentAgent}
            className="w-full cursor-pointer gap-2 sm:w-auto"
            aria-label="Conciliar pagos con un estado de cuenta">
            <Landmark className="size-4" aria-hidden="true" />
            Estado de cuenta
          </Button>

          <Button
            type="button"
            variant="outline"
            onClick={() => setIsExportDialogOpen(true)}
            className="w-full cursor-pointer gap-2 border-emerald-500/30 text-emerald-700 hover:bg-emerald-50 hover:text-emerald-800 dark:border-emerald-500/40 dark:text-emerald-400 dark:hover:bg-emerald-950/40 sm:w-auto"
            aria-label="Abrir modal para exportar pagos a Excel">
            <FileSpreadsheet
              className="size-4 text-emerald-600 dark:text-emerald-400"
              aria-hidden="true"
            />
            Exportar a Excel
          </Button>

          <Button
            type="button"
            variant="secondary"
            onClick={() => void loadPayments("refresh")}
            disabled={isRefreshing || isLoading}
            className="w-full cursor-pointer sm:w-auto"
            aria-label="Actualizar listado de pagos">
            <RefreshCw
              className={`mr-2 size-4 ${isRefreshing ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
            Actualizar
          </Button>
        </div>
      </div>

      {section === "promesas" ? (
        <PaymentPromisesPanel
          initialStatusFilter={promiseStatusFilter}
          onPromisesChanged={() => void refreshExpiredPromiseCount()}
        />
      ) : (
      <div className="space-y-5">
        {expiredPromiseBannerText(expiredPromiseCount) ? (
          <div
            className="flex flex-col gap-3 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-amber-950 sm:flex-row sm:items-center sm:justify-between dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-50"
            role="status">
            <p className="text-sm font-medium">{expiredPromiseBannerText(expiredPromiseCount)}</p>
            <Button
              type="button"
              variant="outline"
              className="border-amber-400 bg-white text-amber-950 hover:bg-amber-100 dark:border-amber-400/60 dark:bg-amber-950 dark:text-amber-50"
              onClick={handleOpenExpiredPromises}>
              Ver promesas
            </Button>
          </div>
        ) : null}
        <PaymentsStats total={total} counts={counts} />
        <PaymentsBankCards
          bankStats={bankStats}
          selectedBank={bank}
          onSelectBank={handleBankCardClick}
        />
        <PaymentsFilters
          searchTerm={searchTerm}
          dateRange={dateRange}
          dateType={dateType}
          status={status}
          saeStage={saeStage}
          bank={bank}
          banks={banks}
          onSearchChange={setSearchTerm}
          onDateRangeChange={handleDateRangeChange}
          onDateTypeChange={handleDateTypeChange}
          onStatusChange={handleStatusChange}
          onSaeStageChange={handleSaeStageChange}
          onBankChange={handleBankChange}
          onClearFilters={handleClearFilters}
        />

        {error ? (
          <p className="rounded-2xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-500/40 dark:bg-red-950/40 dark:text-red-100">
            {error}
          </p>
        ) : null}

        <BulkActionsBar
          selectedCount={selectedIds.length}
          noun={selectedIds.length === 1 ? "pago seleccionado" : "pagos seleccionados"}
          disabled={isReconciling || isBulkProcessing}
          onClear={() => setSelectedIds([])}>
          <Button
            type="button"
            size="sm"
            variant="success"
            disabled={isReconciling || isBulkProcessing}
            onClick={() => setBulkConfirm("approve")}>
            Aprobar seleccionados
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={isReconciling || isBulkProcessing}
            onClick={() => setBulkConfirm("approve_manual")}>
            Aprobar manual
          </Button>
          <Button
            type="button"
            size="sm"
            variant="destructive"
            disabled={isReconciling || isBulkProcessing}
            onClick={() => setBulkConfirm("reject")}>
            Rechazar seleccionados
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={isReconciling || isBulkProcessing}
            onClick={handleReconcileSelected}
            aria-label={`Conciliar ${selectedIds.length} pagos seleccionados`}>
            Conciliar {selectedIds.length}
          </Button>
        </BulkActionsBar>

        {isLoading ? (
          <LoadingState label="Cargando pagos..." />
        ) : (
          <>
            <PaymentsTable
              payments={payments}
              updatingId={updatingId}
              onApprove={handleApprove}
              onApproveManual={handleApproveManual}
              onReject={handleReject}
              onOpenChat={onOpenClientChat}
              onEdit={setEditingPayment}
              agentId={currentAgent?.id ?? null}
              onSaePaymentUpdated={handleSaePaymentUpdated}
              clientsById={clientsById}
              selectedIds={selectedIds}
              onTogglePayment={handleTogglePayment}
              onTogglePage={handleTogglePage}
            />
            <PaymentsPagination
              page={page}
              pageSize={PAGE_SIZE}
              total={total}
              isLoading={isRefreshing}
              onPageChange={setPage}
            />
          </>
        )}
      </div>
      )}

      <PaymentsExportDialog
        open={isExportDialogOpen}
        onOpenChange={setIsExportDialogOpen}
        availableBanks={banks}
        currentBankFilter={bank}
        currentDateRange={dateRange}
        currentDateType={dateType}
        currentStatus={status}
        bankStats={bankStats}
      />

      {currentAgent ? (
        <CreatePaymentDialog
          open={isCreatePaymentOpen}
          onOpenChange={setIsCreatePaymentOpen}
          currentAgent={currentAgent}
          onPaymentCreated={handlePaymentCreated}
        />
      ) : null}

      <BankStatementReconcileDialog
        open={isStatementOpen}
        agentId={currentAgent?.id ?? null}
        onOpenChange={setIsStatementOpen}
        onReconcile={handleStatementReconcile}
      />

      <ReconcileProgressDialog
        open={progressOpen}
        isRunning={progressRunning}
        items={progressItems}
        onOpenChange={setProgressOpen}
      />

      <Dialog
        open={approveAccountPayment !== null}
        onOpenChange={(open) => {
          if (!open && updatingId === null) setApproveAccountPayment(null);
        }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Conciliar y aprobar</DialogTitle>
            <DialogDescription>
              Este pago no tiene cuenta SAE. Elige la cuenta del catálogo para registrarlo, conciliarlo y aprobarlo.
            </DialogDescription>
          </DialogHeader>
          {currentAgent && approveAccountPayment ? (
            <SaeAccountSelect
              id={`approve-account-${approveAccountPayment.id}`}
              agentId={currentAgent.id}
              value={approveAccountId}
              onChange={(account) => setApproveAccountId(account?.id_cuba || "")}
              receiptBank={approveAccountPayment.bank || ""}
            />
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              disabled={updatingId !== null}
              onClick={() => setApproveAccountPayment(null)}>
              Cancelar
            </Button>
            <Button
              type="button"
              disabled={!approveAccountId || updatingId !== null || !approveAccountPayment}
              onClick={() => {
                if (!approveAccountPayment || !approveAccountId) return;
                void finishApprove(approveAccountPayment, approveAccountId);
              }}>
              Conciliar y aprobar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={bulkConfirm !== null}
        onOpenChange={(open) => {
          if (!open && !isBulkProcessing) setBulkConfirm(null);
        }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {bulkConfirm === "reject"
                ? "Rechazar pagos seleccionados"
                : bulkConfirm === "approve_manual"
                  ? "Aprobar pagos manualmente"
                  : "Aprobar y conciliar pagos"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {bulkConfirm === "reject"
                ? `Se rechazarán los pagos seleccionados que aún se puedan revisar.`
                : bulkConfirm === "approve_manual"
                  ? `Se aprobarán en el CRM los pagos seleccionados con monto válido. No se concilian en SAE.`
                  : `Se conciliarán y aprobarán los pagos seleccionados que tengan cuenta SAE. Los que no tengan cuenta se omitirán.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isBulkProcessing}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              disabled={isBulkProcessing || !bulkConfirm}
              className={
                bulkConfirm === "reject"
                  ? "bg-destructive text-destructive-foreground hover:bg-destructive/90"
                  : undefined
              }
              onClick={(event) => {
                event.preventDefault();
                if (!bulkConfirm) return;
                void handleBulkReview(bulkConfirm);
              }}>
              {isBulkProcessing ? "Procesando…" : "Confirmar"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <EditPaymentDialog
        open={editingPayment !== null}
        onOpenChange={(open) => {
          if (!open) setEditingPayment(null);
        }}
        payment={editingPayment}
        currentAgent={currentAgent}
        onPaymentUpdated={handlePaymentUpdated}
      />
    </div>
  );
};
