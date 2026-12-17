import { Badge } from "@/components/ui/badge";
import type { ClientAccountStatus } from "../../_lib/types";

const ACCOUNT_VARIANT: Record<
  ClientAccountStatus,
  "success" | "destructive" | "warning" | "info"
> = {
  "Al día": "success",
  "Con deuda": "destructive",
  Suspendido: "warning",
  Prospecto: "info",
};

interface AccountStatusBadgeProps {
  account: ClientAccountStatus | null;
}

export const AccountStatusBadge = ({ account }: AccountStatusBadgeProps) => {
  if (!account) {
    return <Badge variant="outline">Sin estado</Badge>;
  }

  return <Badge variant={ACCOUNT_VARIANT[account]}>{account}</Badge>;
};
