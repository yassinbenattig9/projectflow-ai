import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { Logout } from "../../components/icons";
import { openShortcutHelp } from "../../components/ShortcutHelp";
import { Kbd, PrefsSwitch, Segmented, useToast } from "../../components/ui";
import { t } from "../../lib/prefs";
import { useMe, useSession } from "../../lib/session";
import { errorText, supabase } from "../../lib/supabase";
import type { Availability } from "../../lib/types";
import { AVAILABILITY_TONE, availabilityLabel } from "../admin/kit";
import { usePlatformMe } from "../platform/data";

const CHOICES: Availability[] = ["available", "busy", "away"]; // on leave comes from an approved leave

/** Availability, theme, language, shortcuts, profile, sign out: the user menu on a computer, the end of "More" on a phone. */
export function UserPanel({ onDone }: { onDone: () => void }) {
  const me = useMe();
  const { signOut } = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const platform = usePlatformMe();
  const [pending, setPending] = useState<Availability | null>(null);
  const set = useMutation({
    mutationFn: async (v: Availability) => {
      const { error } = await supabase.rpc("set_availability", { p_org: me.orgId, p_value: v });
      if (error) throw error;
    },
    onMutate: (v) => setPending(v),
    onError: (e) => toast(errorText(e), "bad"),
    onSettled: async () => {
      await Promise.all([qc.invalidateQueries({ queryKey: ["me"] }), qc.invalidateQueries({ queryKey: ["people"] })]);
      setPending(null); // show the server's value again: the new one, or the old one if the save failed
    },
  });
  const row = "flex min-h-control w-full items-center justify-between gap-3 rounded-md px-2 text-left text-body hover:bg-fg/[.05]";
  return (
    <div className="space-y-1">
      {me.isStaff && (
        <div className="px-2 pb-2">
          <p className="mb-1.5 text-small text-mute">{t("Your availability")}</p>
          <Segmented label={t("Your availability")} value={pending ?? me.membership.availability} onChange={(v) => set.mutate(v)}
            options={CHOICES.map((id) => ({ id, label: availabilityLabel(id), icon: <span aria-hidden className="size-2 rounded-full" style={{ background: AVAILABILITY_TONE[id] }} /> }))} />
        </div>
      )}
      <div className="flex min-h-control items-center justify-between gap-3 px-2 text-body"><span>{t("Theme and language")}</span><PrefsSwitch /></div>
      {platform.data && <Link to="/platform" className={row} onClick={onDone}>{t("Super admin")}</Link>}
      <Link to="/app/settings/profile" className={row} onClick={onDone}>{t("Your profile")}</Link>
      <button type="button" className={`${row} max-lg:hidden`} onClick={() => { onDone(); openShortcutHelp(); }}>{t("Keyboard shortcuts")}<span className="text-mute" aria-hidden><Kbd keys="?" /></span></button>
      <button type="button" className={row} onClick={() => void signOut()}>{t("Sign out")}<Logout size={15} className="text-mute" /></button>
    </div>
  );
}
