/** Full-screen image viewer: native <dialog> (focus trapped and restored, Esc closes), arrow keys step through. */
import { useEffect, useRef } from "react";
import { X } from "../../components/icons";
import { ago } from "../../lib/data";
import { t } from "../../lib/prefs";
import type { Attachment } from "./data";
import { Chevron, Download } from "./icons";

export function Lightbox({ images, index, urls, onIndex, onClose, onDownload, people }: {
  images: Attachment[]; index: number; urls?: Map<string, string>; onIndex: (i: number) => void; onClose: () => void;
  onDownload: (a: Attachment) => void; people?: Map<string, { full_name: string }>;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const img = images[index]!;
  const many = images.length > 1;
  const step = (d: number) => onIndex((index + d + images.length) % images.length);

  useEffect(() => {
    const d = ref.current!, before = document.activeElement as HTMLElement | null;
    d.showModal();
    return () => { d.close(); if (before?.isConnected) before.focus(); };
  }, []);

  return (
    <dialog ref={ref} aria-label={t("Image {n} of {total}: {name}", { n: index + 1, total: images.length, name: img.filename })}
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onKeyDown={(e) => {
        if (!many) return;
        if (e.key === "ArrowRight") { e.preventDefault(); step(1); }
        if (e.key === "ArrowLeft") { e.preventDefault(); step(-1); }
      }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      className="navy m-0 h-dvh max-h-none w-screen max-w-none bg-transparent p-0 text-fg backdrop:bg-transparent">
      <div className="flex h-full flex-col bg-[rgb(6_11_19/.94)]" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
        <header className="flex items-center gap-3 px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="truncate text-[14px] font-medium">{img.filename}</p>
            <p className="text-[12px] text-mute">
              {many && <span className="tabular-nums">{t("{n} of {total}", { n: index + 1, total: images.length })} · </span>}
              {[people?.get(img.uploaded_by ?? "")?.full_name ?? (img.contact_id && t("Customer")), ago(img.created_at)].filter(Boolean).join(" · ")}
            </p>
          </div>
          <button type="button" className="btn btn-quiet btn-sm !px-2" onClick={() => onDownload(img)} aria-label={t("Download “{name}”", { name: img.filename })} title={t("Download")}>
            <Download size={16} />
          </button>
          <button type="button" className="btn btn-quiet btn-sm !px-2" onClick={onClose} aria-label={t("Close")} title={t("Close (Esc)")} autoFocus><X size={16} /></button>
        </header>
        <div className="relative flex min-h-0 flex-1 items-center justify-center px-2 pb-4 sm:px-16" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
          {urls?.get(img.storage_path)
            ? <img key={img.id} src={urls.get(img.storage_path)} alt={img.filename} className="max-h-full max-w-full animate-rise rounded-lg object-contain shadow-[0_30px_80px_-20px_rgb(0_0_0/.6)]" />
            : <p className="text-mute">{t("Loading")}</p>}
          {many && <>
            <button type="button" onClick={() => step(-1)} aria-label={t("Previous image")}
              className="absolute left-2 top-1/2 grid size-10 -translate-y-1/2 place-items-center rounded-full bg-white/10 hover:bg-white/20 sm:left-4"><Chevron dir="left" size={18} /></button>
            <button type="button" onClick={() => step(1)} aria-label={t("Next image")}
              className="absolute right-2 top-1/2 grid size-10 -translate-y-1/2 place-items-center rounded-full bg-white/10 hover:bg-white/20 sm:right-4"><Chevron size={18} /></button>
          </>}
        </div>
      </div>
    </dialog>
  );
}
