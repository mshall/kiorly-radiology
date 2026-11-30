import type { MachineDef } from "./state-machine.ts";

/**
 * KVF 1.2 "external-work-orders": the lifecycle of work made outside the organisation by a vendor (a dental lab crown, an orthotic,
 * a hearing-aid mould). It is NOT a diagnostic order and never enters a laboratory information system. The vertical adds its own
 * item types; KVF owns the lifecycle, try-in and remake loops, and overdue detection.
 */
export type WorkOrderState = "DRAFT" | "SENT" | "ACCEPTED_BY_VENDOR" | "IN_PRODUCTION" | "SHIPPED" | "RECEIVED" | "TRY_IN" | "COMPLETED" | "REMAKE_REQUESTED" | "REJECTED_BY_VENDOR" | "CANCELLED";
export type WorkOrderEvent = "send" | "vendor_accept" | "vendor_reject" | "start_production" | "ship" | "receive" | "try_in" | "adjust" | "complete" | "request_remake" | "cancel";
export const WORK_ORDER_STATES: readonly WorkOrderState[] = ["DRAFT", "SENT", "ACCEPTED_BY_VENDOR", "IN_PRODUCTION", "SHIPPED", "RECEIVED", "TRY_IN", "COMPLETED", "REMAKE_REQUESTED", "REJECTED_BY_VENDOR", "CANCELLED"];

export const externalWorkOrderMachine: MachineDef<WorkOrderState, WorkOrderEvent> = {
  name: "external-work-order",
  initial: "DRAFT",
  terminal: ["COMPLETED", "REJECTED_BY_VENDOR", "CANCELLED"],
  transitions: {
    DRAFT: { send: "SENT", cancel: "CANCELLED" },
    SENT: { vendor_accept: "ACCEPTED_BY_VENDOR", vendor_reject: "REJECTED_BY_VENDOR", cancel: "CANCELLED" },
    ACCEPTED_BY_VENDOR: { start_production: "IN_PRODUCTION", cancel: "CANCELLED" },
    IN_PRODUCTION: { ship: "SHIPPED", cancel: "CANCELLED" },
    SHIPPED: { receive: "RECEIVED" },
    RECEIVED: { try_in: "TRY_IN", complete: "COMPLETED", request_remake: "REMAKE_REQUESTED" },
    TRY_IN: { adjust: "IN_PRODUCTION", complete: "COMPLETED", request_remake: "REMAKE_REQUESTED" },
    REMAKE_REQUESTED: { start_production: "IN_PRODUCTION", cancel: "CANCELLED" },
  },
};

const OPEN: ReadonlySet<WorkOrderState> = new Set(["SENT", "ACCEPTED_BY_VENDOR", "IN_PRODUCTION", "REMAKE_REQUESTED"]);
/** Overdue: still with the vendor after the due date. Received, try-in and terminal orders are never overdue. */
export function isWorkOrderOverdue(state: WorkOrderState, dueAt: string, now: string): boolean {
  return OPEN.has(state) && Date.parse(now) > Date.parse(dueAt);
}
/** Number of remakes in a work order history. */
export function remakeCount(history: readonly { event: string }[]): number { return history.filter((h) => h.event === "request_remake").length; }
