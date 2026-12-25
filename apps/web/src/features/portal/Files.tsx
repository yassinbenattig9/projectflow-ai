import { useId } from "react";
import { X } from "../../components/icons";
import { locale, t } from "../../lib/prefs";
import { formatBytes } from "../files/lib";
import { ACCEPT, MAX_FILE, MAX_FILES } from "./api";

/** Files to send with a message, chosen but not uploaded yet. */
export function FilePicker({ files, onChange, problem, onProblem }: { files: File[]; onChange: (f: File[]) => void; problem: string | null; onProblem: (p: string | null) => void }) {
  const id = useId();
  const add = (list: File[]) => {
    const ok = list.filter((f) => f.size > 0 && f.size <= MAX_FILE && ACCEPT.split(",").some((x) => f.name.toLowerCase().endsWith(x)));
    const next = [...files, ...ok].slice(0, MAX_FILES);
    onProblem(ok.length < list.length ? t("Some files were left out: images, PDF, text and Office documents up to 10 MB each are accepted.")
      : files.length + ok.length > MAX_FILES ? t("You can send up to {n} files.", { n: MAX_FILES }) : null);
    onChange(next);
  };
  return (
    <div>
      <label htmlFor={id} className="label">{t("Files")} <span className="font-normal text-dim">{t("(optional)")}</span></label>
      <input id={id} type="file" multiple accept={ACCEPT} aria-describedby={`${id}-h`} className="block w-full text-[13.5px] text-mute file:mr-3 file:h-9 file:cursor-pointer file:rounded-lg file:border file:border-solid file:border-line-strong file:bg-surface file:px-3 file:text-fg"
        onChange={(e) => { add([...(e.target.files ?? [])]); e.target.value = ""; }} />
      <p id={`${id}-h`} className="mt-1 text-[12.5px] text-mute">{t("Up to {n} images, PDF, text or Office files, 10 MB each.", { n: MAX_FILES })}</p>
      {problem && <p role="alert" className="mt-1 text-[13px] text-bad">{problem}</p>}
      {files.length > 0 && (
        <ul className="mt-2 space-y-1.5">
          {files.map((f, i) => (
            <li key={i} className="flex items-center gap-2 rounded-lg border border-line bg-surface py-1 pl-3 pr-1 text-[13.5px]">
              <span className="min-w-0 flex-1 truncate">{f.name}</span><span className="text-mute">{formatBytes(f.size, locale())}</span>
              <button type="button" className="btn btn-quiet !px-2" onClick={() => onChange(files.filter((_, j) => j !== i))} aria-label={t("Remove “{name}”", { name: f.name })}><X size={14} /></button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
