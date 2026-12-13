import type { Shipment } from "./api";
export function ready(s: Shipment & { request?: string }, status: string) {
  return (
    !s.request &&
    status === "pending_fulfillment" &&
    s.status === "created" &&
    s.fulfillment_method === "shipping" &&
    !s.tracking?.tracking_code &&
    !s.documents?.label_url &&
    !s.required_actions.length &&
    (!s.ship_after || Date.parse(s.ship_after) <= Date.now())
  );
}
