import { t } from "../../lib/prefs";

/** Add to a tickets select to know the outside contact who asked (null for a member's ticket, and for viewers who may not see contacts). */
export const TICKET_CONTACT = "contacts!tickets_contact_id_fkey(full_name, email)";
export interface ContactName { full_name: string; email: string }

export const contactName = (c: ContactName) => c.full_name || c.email;

/** Who asked, member or contact. `people` comes from usePeople(orgId). */
export function requesterName(tk: { requester_id: string | null; contacts?: ContactName | null }, people?: Map<string, { full_name: string }>) {
  if (tk.contacts) return contactName(tk.contacts);
  return (tk.requester_id && people?.get(tk.requester_id)?.full_name) || t("Someone");
}
