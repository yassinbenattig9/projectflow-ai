import { useState } from "react";
import { t } from "../lib/prefs";
import { keyParts, useActiveShortcuts, useShortcuts, useSingleKeys } from "../lib/shortcuts";
import { Dialog, Kbd } from "./ui";

let openHelp = () => {};
/** Opens the sheet from a menu item: the way in when plain-key shortcuts, `?` included, are off. */
export const openShortcutHelp = () => openHelp();

/** Mount once in the app shell. `?` (or ⌘/) lists what is active on this screen and holds the on/off switch. */
export function ShortcutHelp() {
  const [open, setOpen] = useState(false);
  const [on, setOn] = useSingleKeys();
  openHelp = () => setOpen(true);
  useShortcuts([{ keys: "?", label: t("Keyboard shortcuts"), run: openHelp }, { keys: "mod+/", label: t("Keyboard shortcuts"), run: openHelp }]);
  const active = useActiveShortcuts();
  return (
    <Dialog open={open} onClose={() => setOpen(false)} title={t("Keyboard shortcuts")}>
      <label className="flex cursor-pointer items-start gap-3 rounded-lg bg-fg/[.04] p-3">
        <input type="checkbox" role="switch" className="mt-0.5 size-4 shrink-0" checked={on} onChange={(e) => setOn(e.target.checked)} />
        <span><span className="font-medium">{t("Single-key shortcuts")}</span>
          <span className="block text-small text-mute">{t("Turn this off if you use voice control, or if keys fire by accident. Shortcuts with {mod} always work.", { mod: keyParts("mod+k")[0]![0]! })}</span></span>
      </label>
      <dl className="mt-3 divide-y divide-line">
        {active.filter((s) => on || s.keys.includes("mod+")).map((s) => (
          <div key={s.keys} className="flex items-center justify-between gap-4 py-2"><dt>{s.label}</dt><dd className="text-mute"><Kbd keys={s.keys} /></dd></div>
        ))}
      </dl>
    </Dialog>
  );
}
