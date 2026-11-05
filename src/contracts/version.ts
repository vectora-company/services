import { z } from "zod";

/** Faixa de versões maiores que um lado entende. */
export interface VersionRange {
  min: number;
  max: number;
}

/**
 * Faixa suportada por contrato. Um contrato só sai da faixa depois de a versão
 * seguinte ter ficado publicada por pelo menos uma versão maior; o consumidor
 * recebe a negociação por `negotiateMajor` e nunca assume a versão do outro
 * lado.
 */
export const CONTRACT_VERSIONS = {
  identity: { min: 1, max: 1 },
  entitlement: { min: 1, max: 1 },
  device: { min: 1, max: 1 },
  session: { min: 1, max: 1 },
  events: { min: 1, max: 1 },
  job: { min: 1, max: 1 },
  callback: { min: 1, max: 1 },
} as const satisfies Record<string, VersionRange>;

export type ContractName = keyof typeof CONTRACT_VERSIONS;

function isValid(range: VersionRange): boolean {
  return (
    Number.isInteger(range.min) &&
    Number.isInteger(range.max) &&
    range.min >= 1 &&
    range.max >= range.min
  );
}

/**
 * Maior versão maior que as duas faixas entendem, ou `null` quando elas não se
 * cruzam ou alguma é inválida.
 */
export function negotiateMajor(
  client: VersionRange,
  server: VersionRange,
): number | null {
  if (!isValid(client) || !isValid(server)) return null;
  const highest = Math.min(client.max, server.max);
  const lowest = Math.max(client.min, server.min);
  return highest >= lowest ? highest : null;
}

/** Identificador opaco usado em caminhos, chaves e logs: sem separadores. */
export const IdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9._:-]+$/);

export const TimestampSchema = z.iso.datetime();
