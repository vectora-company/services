/** Contadores operacionais sem payloads, tokens ou identificadores de usuário. */
export const GATEWAY_EVENTS = [
  "connected",
  "disconnected",
  "forwarded",
  "queued",
  "expired",
  "flushed",
  "timeout",
  "revoked",
] as const;
export type GatewayEvent = (typeof GATEWAY_EVENTS)[number];
export interface GatewayOperations {
  since: number;
  counts: Record<GatewayEvent, number>;
}
export function emptyOperations(now: number): GatewayOperations {
  return {
    since: now,
    counts: Object.fromEntries(
      GATEWAY_EVENTS.map((event) => [event, 0]),
    ) as GatewayOperations["counts"],
  };
}
