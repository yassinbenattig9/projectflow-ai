import { locale, t } from "../../lib/prefs";
import type { Entry } from "../admin/auditText";

const EVENTS: Record<string, (name: string, actor: string, after: Record<string, unknown>) => string> = {
  signed_in: (name) => t("{name} signed in", { name }),
  sign_in_failed: (name) => t("Wrong password for the account of {name}", { name }),
  code_failed: (name) => t("Wrong verification code for the account of {name}", { name }),
  password_changed: (name) => t("{name} changed their password", { name }),
  email_changed: (name) => t("{name} changed their email address", { name }),
  mfa_on: (name) => t("{name} turned on two-step verification", { name }),
  mfa_off: (name) => t("{name} turned off two-step verification", { name }),
  mfa_reset: (name, actor) => t("{actor} reset the two-step verification of {name}", { name, actor }),
  recovery_used: (name) => t("{name} used a recovery code", { name }),
  sessions_ended: (name, _a, x) => t("{name} signed out other sessions ({n})", { name, n: Number(x.count) || 0 }),
  exported: (name, _a, x) => t("{name} exported: {what}", { name, what: t(String(x.what ?? "")) }),
};
/** An account event as a sentence; null for ordinary changes, which the audit page words itself. */
export function securityText(e: Entry, nameOf: (id: unknown) => string | null) {
  const name = (id: unknown) => nameOf(id) ?? t("former member");
  const now = e.after ?? {}, was = e.before ?? {};
  if (e.entity === "security_settings") {
    const who = { name: name(e.actor_id) };
    if ((now.mfa_required_from ?? null) !== (was.mfa_required_from ?? null)) {
      return now.mfa_required_from ? t("{name} required two-step verification for everyone from {date}", { ...who, date: new Date(String(now.mfa_required_from)).toLocaleDateString(locale(), { dateStyle: "long" }) })
        : t("{name} made two-step verification optional", who);
    }
    return now.audit_retention_days ? t("{name} set the audit log to keep {n} days", { ...who, n: Number(now.audit_retention_days) }) : t("{name} set the audit log to keep everything", who);
  }
  if (e.entity !== "security") return null;
  return EVENTS[e.action]?.(name(e.entity_id), name(e.actor_id), now) ?? null;
}
