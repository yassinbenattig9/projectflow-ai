import { useEffect } from "react";
import { supabase } from "../../lib/supabase";
import type { PanelProps } from "../registry";

/** Shows nothing: tells the server this item is on screen and in use, so its notifications are read and not emailed. */
export default function Seen({ entity, id, orgId }: PanelProps) {
  useEffect(() => {
    let active = Date.now(), last = 0;
    const tick = () => {
      if (document.visibilityState !== "visible" || !document.hasFocus() || Date.now() - active > 180_000 || Date.now() - last < 30_000) return;
      last = Date.now();
      void supabase.rpc("notifications_seen", { p_org: orgId, p_entity: entity, p_id: id }).then(() => {}); // best effort: at worst an email too many
    };
    const used = () => { active = Date.now(); tick(); };
    tick();
    const timer = setInterval(tick, 60_000), events = ["focus", "keydown", "pointerdown"] as const;
    for (const e of events) window.addEventListener(e, used);
    return () => { clearInterval(timer); for (const e of events) window.removeEventListener(e, used); };
  }, [entity, id, orgId]);
  return null;
}
