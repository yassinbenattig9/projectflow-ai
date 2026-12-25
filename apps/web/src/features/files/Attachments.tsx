/**
 * Attachments on a ticket, task, project or doc page: drop, paste or browse (several at once), live progress,
 * thumbnails and a lightbox for images, signed links for the rest, delete with a named confirmation.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useEffect, useId, useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import { X } from "../../components/icons";
import { Avatar, Spinner, useToast } from "../../components/ui";
import { ago, useLive, usePeople } from "../../lib/data";
import { locale, t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { errorText, supabase } from "../../lib/supabase";
import { useConfirm } from "../admin/kit";
import { Trash } from "../work/icons";
import { deleteAttachment, downloadUrl, uploadFile, useAttachments, useCanAttach, useSignedUrls, type Attachment } from "./data";
import { Download, KindIcon, Paperclip, Upload } from "./icons";
import { Lightbox } from "./Lightbox";
import { ACCEPT, formatBytes, kindOf, previewable, problemWith, type FileEntity } from "./lib";

interface Pending { key: string; name: string; progress: number; abort: AbortController }

const problemText = (name: string, p: NonNullable<ReturnType<typeof problemWith>>) =>
  p === "too_big" ? t("“{name}” is over 25 MB. Compress it or share a link instead.", { name })
  : p === "empty" ? t("“{name}” is empty.", { name })
  : t("“{name}” isn't a type we accept. Use PDF, images, Office documents, text or ZIP.", { name });

/** Pasted screenshots arrive as "image.png": give them a name that says when. */
function named(f: File) {
  if (!/^image\.\w+$/.test(f.name)) return f;
  const d = new Date(), p2 = (n: number) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
  return new File([f], `screenshot-${stamp}.${f.name.split(".").pop()}`, { type: f.type });
}

export function Attachments({ entity, id, orgId, framed }: { entity: FileEntity; id: string; orgId: string; framed?: boolean }) {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const [confirm, confirmDialog] = useConfirm();
  const listKey = ["files", "list", entity, id];
  const list = useAttachments(entity, id);
  const can = useCanAttach(orgId, entity, id);
  const { data: people } = usePeople(orgId);
  useLive("attachments", [listKey], `entity_id=eq.${id}`);
  const files = list.data ?? [];
  // on a customer's ticket, a file from the team stays internal until someone shares it
  const { data: external } = useQuery({
    queryKey: ["ticket-external", id], enabled: entity === "ticket" && me.isStaff, staleTime: Infinity,
    queryFn: async () => {
      const { data, error } = await supabase.from("tickets").select("contact_id").eq("id", id).maybeSingle();
      if (error) throw error;
      return !!data?.contact_id;
    },
  });
  const share = async (f: Attachment) => {
    const { error } = await supabase.from("attachments").update({ shared: !f.shared }).eq("id", f.id);
    if (error) return toast(errorText(error), "bad");
    toast(f.shared ? t("“{name}” is internal again", { name: f.filename }) : t("The customer can now open “{name}”", { name: f.filename }));
    qc.invalidateQueries({ queryKey: listKey });
  };
  const signed = useSignedUrls(files.map((f) => f.storage_path));
  const [pending, setPending] = useState<Pending[]>([]);
  const [problems, setProblems] = useState<string[]>([]);
  const [announce, setAnnounce] = useState("");
  const [over, setOver] = useState(false);
  const [viewing, setViewing] = useState<number | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const headingId = useId(), hintId = useId();
  const images = files.filter((f) => previewable(f.mime_type));

  // cancel uploads still running when the panel goes away
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  useEffect(() => () => pendingRef.current.forEach((p) => p.abort.abort()), []);

  const add = (incoming: File[]) => {
    if (!incoming.length) return;
    const bad: string[] = [];
    const ok = incoming.map(named).filter((f) => {
      const p = problemWith(f);
      if (p) bad.push(problemText(f.name, p));
      return !p;
    });
    setProblems(bad);
    if (!ok.length) return; // the alert below announces the problems
    setAnnounce(ok.length === 1 ? t("Uploading “{name}”…", { name: ok[0]!.name }) : t("Uploading {n} files…", { n: ok.length }));
    let done = 0, failed = 0;
    ok.forEach((file) => {
      const item: Pending = { key: crypto.randomUUID(), name: file.name, progress: 0, abort: new AbortController() };
      setPending((x) => [...x, item]);
      uploadFile(orgId, entity, id, file, (r) => setPending((x) => x.map((p) => (p.key === item.key ? { ...p, progress: r } : p))), item.abort.signal)
        .then(() => { done++; })
        .catch((e: unknown) => {
          if ((e as Error).name === "AbortError") return;
          failed++;
          setProblems((x) => [...x, t("“{name}” couldn't be uploaded: {error}", { name: file.name, error: errorText(e) })]);
        })
        .finally(() => {
          setPending((x) => x.filter((p) => p.key !== item.key));
          qc.invalidateQueries({ queryKey: listKey });
          if (done + failed === ok.length && done) {
            setAnnounce(done === 1 ? t("“{name}” uploaded.", { name: ok.length === 1 ? file.name : t("1 file") }) : t("{n} files uploaded.", { n: done }));
          }
        });
    });
  };

  const remove = async (a: Attachment) => {
    const yes = await confirm({
      title: t("Delete “{name}”?", { name: a.filename }),
      body: t("Everyone who can see this page loses access to it. This can't be undone."),
      action: t("Delete file"), danger: true,
    });
    if (!yes) return;
    try {
      await deleteAttachment(a);
      qc.invalidateQueries({ queryKey: listKey });
      toast(t("“{name}” deleted", { name: a.filename }));
      setAnnounce(t("“{name}” deleted", { name: a.filename }));
    } catch (e) { toast(errorText(e), "bad"); }
  };

  const download = async (a: Attachment) => {
    try { window.location.assign(await downloadUrl(a)); } catch (e) { toast(errorText(e), "bad"); }
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    if (can.data) add([...e.dataTransfer.files]);
  };
  const onPaste = (e: ClipboardEvent) => {
    const pasted = [...e.clipboardData.files];
    if (!pasted.length || !can.data) return;
    e.preventDefault();
    add(pasted);
  };

  if (list.isPending || can.isPending) return <div className="flex h-16 items-center justify-center text-mute"><Spinner /></div>;
  if (!can.data && !files.length) return null; // nothing to show and nothing they may add (e.g. a project they aren't part of)

  return (
    <section aria-labelledby={headingId} className={clsx(framed && "card p-5")}>
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 id={headingId} className="flex items-center gap-2 text-[15px] font-medium">
          <Paperclip size={15} /> {t("Files")}
          {files.length > 0 && <span className="rounded-full bg-fg/[.06] px-2 py-0.5 text-[12px] font-medium tabular-nums text-mute">{files.length}</span>}
        </h2>
        {can.data && files.length > 0 && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => input.current?.click()}><Upload size={14} /> {t("Add files")}</button>
        )}
      </div>
      <p className="sr-only" aria-live="polite" aria-atomic="true">{announce}</p>

      {/* columns follow the list's own width, not the screen's: it also lives in the 340px side panel of a ticket */}
      {files.length > 0 && (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(16rem,100%),1fr))] gap-2" aria-label={t("Attached files")}>
          {files.map((f) => {
            const kind = kindOf(f.mime_type);
            const url = signed.data?.get(f.storage_path);
            const who = people?.get(f.uploaded_by ?? "");
            const meta = [formatBytes(f.size_bytes, locale()), f.contact_id ? t("Customer") : who?.full_name, ago(f.created_at)].filter(Boolean).join(" · ");
            return (
              <li key={f.id} className="group flex min-w-0 items-center gap-3 rounded-xl border border-line bg-surface p-2 pr-1.5">
                {previewable(f.mime_type) ? (
                  <button type="button" onClick={() => setViewing(images.indexOf(f))}
                    className="size-11 shrink-0 overflow-hidden rounded-lg border border-line bg-fg/[.04]" aria-label={t("View “{name}”", { name: f.filename })}>
                    {url ? <img src={url} alt="" loading="lazy" className="size-full object-cover" /> : <span className="grid size-full place-items-center text-mute"><KindIcon kind="image" size={18} /></span>}
                  </button>
                ) : (
                  <span className="grid size-11 shrink-0 place-items-center rounded-lg bg-fg/[.05] text-mute"><KindIcon kind={kind} size={19} /></span>
                )}
                <div className="min-w-0 flex-1">
                  {previewable(f.mime_type) ? (
                    <button type="button" onClick={() => setViewing(images.indexOf(f))} className="block max-w-full truncate text-left text-[13.5px] font-medium hover:underline">{f.filename}</button>
                  ) : url ? (
                    <a href={url} target="_blank" rel="noopener noreferrer" className="block truncate text-[13.5px] font-medium hover:underline">
                      {f.filename}<span className="sr-only"> {t("(opens in a new tab)")}</span>
                    </a>
                  ) : <span className="block truncate text-[13.5px] font-medium">{f.filename}</span>}
                  <p className="truncate text-[12px] text-mute">{meta}</p>
                  {external && !f.contact_id && (
                    <label className="mt-1 flex cursor-pointer items-center gap-1.5 text-[12px]">
                      <input type="checkbox" checked={f.shared} onChange={() => share(f)} aria-label={t("Share “{name}” with the customer", { name: f.filename })} /> {t("Shared with the customer")}
                    </label>
                  )}
                </div>
                <div className="flex shrink-0 items-center">
                  <button type="button" className="btn btn-quiet btn-sm !px-2" onClick={() => download(f)}
                    aria-label={t("Download “{name}”", { name: f.filename })} title={t("Download")}><Download size={15} /></button>
                  {(f.uploaded_by === me.id || me.isLead) && (
                    <button type="button" className="btn btn-quiet btn-sm !px-2 hover:text-bad" onClick={() => remove(f)}
                      aria-label={t("Delete “{name}”", { name: f.filename })} title={t("Delete")}><Trash size={15} /></button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {pending.length > 0 && (
        <ul className="mt-2 space-y-2" aria-label={t("Uploads in progress")}>
          {pending.map((p) => (
            <li key={p.key} className="flex items-center gap-3 rounded-xl border border-line bg-surface px-3 py-2">
              <div className="min-w-0 flex-1">
                <div className="flex justify-between gap-2 text-[12.5px]">
                  <span className="truncate font-medium">{p.name}</span>
                  <span className="shrink-0 tabular-nums text-mute">{Math.round(p.progress * 100)} %</span>
                </div>
                <progress className="mt-1.5 block h-1 w-full appearance-none overflow-hidden rounded-full bg-fg/[.08] [&::-moz-progress-bar]:bg-fg [&::-webkit-progress-bar]:bg-fg/[.08] [&::-webkit-progress-value]:bg-fg" value={p.progress} max={1}
                  aria-label={t("Uploading “{name}”", { name: p.name })} />
              </div>
              <button type="button" className="btn btn-quiet btn-sm !px-2" onClick={() => p.abort.abort()} aria-label={t("Cancel uploading “{name}”", { name: p.name })}><X size={14} /></button>
            </li>
          ))}
        </ul>
      )}

      {problems.length > 0 && (
        <div role="alert" className="mt-2 flex items-start gap-2 rounded-xl border border-bad/30 bg-bad/10 px-3 py-2 text-[13px] text-bad">
          <ul className="flex-1 space-y-0.5">{problems.map((p, i) => <li key={i}>{p}</li>)}</ul>
          <button type="button" className="shrink-0 opacity-80 hover:opacity-100" onClick={() => setProblems([])} aria-label={t("Dismiss")}><X size={14} /></button>
        </div>
      )}

      {can.data && (
        <div
          tabIndex={0} role="group" aria-label={t("Add files")} aria-describedby={hintId}
          onDragEnter={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setOver(true); } }}
          onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) e.preventDefault(); }}
          onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false); }}
          onDrop={onDrop} onPaste={onPaste}
          className={clsx("mt-2 flex flex-col items-center justify-center gap-1 rounded-xl border border-dashed px-4 text-center transition-colors",
            files.length ? "py-3" : "py-6", over ? "border-fg bg-fg/[.05]" : "border-line-strong hover:bg-fg/[.02]")}>
          {!files.length && <span className="mb-1 grid size-9 place-items-center rounded-full bg-fg/[.06] text-mute"><Upload size={16} /></span>}
          <p className="text-[13px]">
            {over ? t("Drop to upload") : <>
              {files.length ? t("Drop more files here, or") : t("No files yet. Drop them here, or")}{" "}
              <button type="button" className="font-medium underline decoration-line-strong underline-offset-2 hover:decoration-fg" onClick={() => input.current?.click()}>{t("browse")}</button>
            </>}
          </p>
          <p id={hintId} className="text-[12px] text-mute">{t("Click here and paste a screenshot. Up to 25 MB each: PDF, images, Office, text, ZIP.")}</p>
          <input ref={input} type="file" multiple accept={ACCEPT} className="sr-only" tabIndex={-1} aria-hidden="true"
            onChange={(e) => { add([...(e.target.files ?? [])]); e.target.value = ""; }} />
        </div>
      )}

      {viewing !== null && images[viewing] && (
        <Lightbox images={images} index={viewing} urls={signed.data} onIndex={setViewing} onClose={() => setViewing(null)} onDownload={download}
          people={people} />
      )}
      {confirmDialog}
    </section>
  );
}

export function Uploader({ id, people }: { id: string; people?: Map<string, { full_name: string; avatar_color?: string }> }) {
  const p = people?.get(id);
  return <span className="inline-flex items-center gap-1.5"><Avatar name={p?.full_name} color={p?.avatar_color} size={18} />{p?.full_name ?? "—"}</span>;
}
