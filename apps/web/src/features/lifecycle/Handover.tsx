/** Remove someone, or leave: what they hold, who takes it over, then one database call that does both. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { ErrorNote, Spinner, useToast } from "../../components/ui";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import type { Role } from "../../lib/types";
import { Modal, must, plural, useMembers } from "../admin/kit";

interface Counts { tickets: number; tasks: number; projects: number; approvals: number; teams: number }
export interface Leaver { user_id: string; role: Role; name: string }

const lines = (c: Counts) => [
  c.tickets && plural(c.tickets, t("{n} open ticket", { n: c.tickets }), t("{n} open tickets", { n: c.tickets })),
  c.tasks && plural(c.tasks, t("{n} open task", { n: c.tasks }), t("{n} open tasks", { n: c.tasks })),
  c.projects && plural(c.projects, t("{n} project", { n: c.projects }), t("{n} projects", { n: c.projects })),
  c.approvals && plural(c.approvals, t("{n} approval to give", { n: c.approvals }), t("{n} approvals to give", { n: c.approvals })),
  c.teams && plural(c.teams, t("{n} team to lead", { n: c.teams }), t("{n} teams to lead", { n: c.teams })),
].filter(Boolean) as string[];

export function Handover({ who, onClose, onDone }: { who: Leaver | null; onClose: () => void; onDone: () => void }) {
  return who ? <Dialog key={who.user_id} who={who} onClose={onClose} onDone={onDone} /> : null;
}

function Dialog({ who, onClose, onDone }: { who: Leaver; onClose: () => void; onDone: () => void }) {
  const me = useMe();
  const id = useId();
  const qc = useQueryClient();
  const toast = useToast();
  const self = who.user_id === me.id;
  const [successor, setSuccessor] = useState("");
  const { data: members } = useMembers(me.orgId);
  const counts = useQuery({
    queryKey: ["lifecycle", "preview", me.orgId, who.user_id],
    staleTime: 0,
    queryFn: () => must(supabase.rpc("offboard_preview", { p_org: me.orgId, p_user: who.user_id })) as Promise<Counts>,
  });
  const go = useMutation({
    mutationFn: () => must(supabase.rpc("offboard_member", { p_org: me.orgId, p_user: who.user_id, p_successor: successor || null })),
    onSuccess: () => {
      toast(self ? t("You left {org}", { org: me.orgName }) : t("Member removed"));
      onDone();
      void qc.invalidateQueries(self ? undefined : { queryKey: ["admin", "members", me.orgId] });
      void qc.invalidateQueries({ queryKey: ["people", me.orgId] });
    },
  });
  const held = counts.data ? lines(counts.data) : [];
  const choices = (members ?? []).filter((m) => m.user_id !== who.user_id && (m.role !== "requester" || who.role === "requester"));
  return (
    <Modal open onClose={onClose} title={self ? t("Leave {org}?", { org: me.orgName }) : t("Remove {name}?", { name: who.name })}
      footer={<>
        <button className="btn btn-ghost" onClick={onClose}>{t("Cancel")}</button>
        <button className="btn btn-solid" disabled={go.isPending || !counts.data} onClick={() => go.mutate()}>
          {go.isPending ? <Spinner /> : self ? t("Leave workspace") : t("Remove {name}", { name: who.name.split(" ")[0]! })}
        </button>
      </>}>
      <div className="space-y-4 text-[14.5px]">
        <p className="text-mute">{self
          ? t("You lose access right away, along with your skills and team places. An admin has to invite you to come back.")
          : t("{name} loses access to {org} right away, along with their skills and team places. What they already did stays in the history.", { name: who.name, org: me.orgName })}</p>
        <ErrorNote error={counts.error} />
        {counts.isPending ? <div className="skeleton h-16" /> : held.length > 0 && (
          <>
            <div>
              <p className="font-medium">{self ? t("You still hold:") : t("They still hold:")}</p>
              <ul className="mt-1 list-disc pl-5 text-mute">{held.map((x) => <li key={x}>{x}</li>)}</ul>
            </div>
            <div>
              <label htmlFor={id} className="label">{t("Who takes over?")}</label>
              <select id={id} className="field" value={successor} onChange={(e) => setSuccessor(e.target.value)} aria-describedby={`${id}-hint`}>
                <option value="">{t("Nobody in particular")}</option>
                {choices.map((m) => <option key={m.user_id} value={m.user_id}>{m.profiles.full_name}</option>)}
              </select>
              <p id={`${id}-hint`} className="mt-1.5 text-[13px] text-mute">
                {successor ? t("Everything above goes to this person, who is notified.")
                  : t("Tickets go back to the queue and tasks lose this assignee. Projects and approvals go to a manager or an admin.")}
              </p>
            </div>
          </>
        )}
        <ErrorNote error={go.error} />
      </div>
    </Modal>
  );
}
