import { useState, type ReactNode } from "react";
import { useToast } from "../../components/ui";
import { t } from "../../lib/prefs";
import { Modal } from "../admin/kit";

export function CopyButton({ text, label, className = "btn btn-ghost btn-sm" }: { text: string; label: string; className?: string }) {
  const [done, setDone] = useState(false), toast = useToast();
  async function copy() {
    try { await navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 2000); }
    catch { toast(t("Your browser blocked the copy. Select the text and copy it by hand."), "bad"); }
  }
  return <button type="button" className={className} aria-label={label} onClick={() => void copy()}><span aria-live="polite">{done ? t("Copied") : t("Copy")}</span></button>;
}

/** A key or signing secret, the only time it is shown. */
export function SecretModal({ secret, title, onClose, children }: { secret: string | null; title: string; onClose: () => void; children: ReactNode }) {
  return (
    <Modal wide open={!!secret} onClose={onClose} title={title} footer={<button type="button" className="btn btn-solid" onClick={onClose}>{t("I have saved it")}</button>}>
      <p className="mb-3 text-[14.5px] text-mute">{children}</p>
      <div className="flex flex-col gap-2 sm:flex-row">
        <input readOnly className="field min-w-0 flex-1 font-mono text-[13px]" value={secret ?? ""} aria-label={title} onFocus={(e) => e.target.select()} />
        <CopyButton text={secret ?? ""} label={t("Copy")} className="btn btn-ghost" />
      </div>
    </Modal>
  );
}
