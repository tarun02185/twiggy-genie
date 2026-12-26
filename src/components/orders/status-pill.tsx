import { CircleCheck, CircleDot, CircleX } from "lucide-react";
import { cn } from "cn";
import type { Order } from "../../contracts/checkout";
import { deliverySteps } from "../../contracts/orders";

export function statusLabel(status: Order["status"]) {
  return deliverySteps.find((step) => step.status === status)?.label ?? "Cancelled";
}

/** Order status in words with a matching shape: in progress, delivered or cancelled. */
export function StatusPill({ status, className }: { status: Order["status"]; className?: string }) {
  const tone = status === "DELIVERED" ? "bg-success-surface text-success" : status === "CANCELLED" ? "bg-stone text-muted-foreground" : "bg-warning-surface text-warning";
  const Icon = status === "DELIVERED" ? CircleCheck : status === "CANCELLED" ? CircleX : CircleDot;
  return (
    <span className={cn("inline-flex min-h-8 items-center gap-1.5 rounded-full px-3 text-sm font-semibold", tone, className)}>
      <Icon aria-hidden="true" className="size-4" />{statusLabel(status)}
    </span>
  );
}
