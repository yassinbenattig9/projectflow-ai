/** Starter templates create_workspace knows (supabase/migrations/20261224000100_onboarding.sql). */
export const TEMPLATES = ["it", "hr", "facilities", "services", "generic"] as const;
export type Template = (typeof TEMPLATES)[number];

/** Every IANA zone the browser knows (empty on old engines). */
export const allZones = (): string[] => (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];

/** The browser's zone when it is a real one, else UTC. The list always offers UTC first and contains the result. */
export function defaultZone(zones: string[], browser = Intl.DateTimeFormat().resolvedOptions().timeZone): { zone: string; zones: string[] } {
  const zone = browser && (zones.length === 0 || zones.includes(browser)) ? browser : "UTC";
  const list = ["UTC", ...zones.filter((z) => z !== "UTC")];
  return { zone, zones: list.includes(zone) ? list : [zone, ...list] };
}

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/; // same rule as the invitations table
/** Addresses pasted as a list (commas, semicolons, spaces or new lines; "Name <a@b.c>" works): unique valid ones and the rest. */
export function parseEmails(text: string): { valid: string[]; invalid: string[] } {
  const valid = new Set<string>(), invalid = new Set<string>();
  for (const entry of text.split(/[,;\n]+/)) {
    const named = entry.match(/<([^>]*)>/);
    for (const raw of named ? [named[1]!] : entry.split(/\s+/)) {
      const x = raw.trim().toLowerCase();
      if (!x) continue;
      if (EMAIL.test(x) && x.length <= 254) valid.add(x); else invalid.add(raw.trim());
    }
  }
  return { valid: [...valid], invalid: [...invalid] };
}

/**
 * Did sign-up hit an address that already has an account? Only when Supabase says so itself (email confirmation off).
 * With confirmation on it hides this on purpose (a user with no identities); we keep it hidden and show the inbox screen,
 * which also points existing users to sign-in and password reset.
 */
export function alreadyRegistered(error: { message?: string; code?: string } | null): boolean {
  return !!error && (error.code === "user_already_exists" || /already (registered|exists)/i.test(error.message ?? ""));
}
