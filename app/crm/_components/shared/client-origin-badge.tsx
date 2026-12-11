import { Badge } from "@/components/ui/badge";
import {
  CLIENT_ORIGIN_LABEL,
  clientBillingOrigin,
  type ClientBillingOrigin,
  type ClientOriginSource,
} from "../../_lib/client-origin";

const ORIGIN_VARIANT: Record<
  ClientBillingOrigin,
  "success" | "outline"
> = {
  sae: "success",
  sin_ficha: "outline",
};

interface ClientOriginBadgeProps {
  client: ClientOriginSource;
  className?: string;
}

export const ClientOriginBadge = ({ client, className }: ClientOriginBadgeProps) => {
  const origin = clientBillingOrigin(client);
  if (origin === "sin_ficha") return null;

  const label = CLIENT_ORIGIN_LABEL[origin];

  return (
    <Badge variant={ORIGIN_VARIANT[origin]} className={className} aria-label={`Origen ${label}`}>
      {label}
    </Badge>
  );
};
