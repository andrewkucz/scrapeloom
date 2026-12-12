export type BotProtectionProvider =
  | "cloudflare"
  | "akamai"
  | "datadome"
  | "perimeterx"
  | "imperva"
  | "aws-waf"
  | "kasada"
  | "sucuri"
  | "f5"
  | "vercel"
  | "anubis"
  | "wordfence"
  /** A captcha or "verify you are human" page from an unidentified vendor. */
  | "unknown";
export interface BotProtectionDetection {
  provider: BotProtectionProvider;
  /** Human-readable description of the signal that triggered the detection. */
  reason: string;
}
export interface BotProtectionInput {
  status: number;
  headers: Headers;
  body: string;
}
/**
 * Inspects a response for signs that it was blocked or challenged by bot
 * protection (Cloudflare, Akamai, DataDome, HUMAN/PerimeterX, Imperva, AWS
 * WAF, Kasada, Sucuri, F5, Vercel, Anubis, Wordfence, or a generic captcha).
 * Returns `undefined` when no known signal is present.
 */
export declare function detectBotProtection(
  input: BotProtectionInput,
): BotProtectionDetection | undefined;
