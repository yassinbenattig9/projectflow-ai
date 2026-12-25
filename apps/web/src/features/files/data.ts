/** Files data: attachment lists, uploads with progress, signed URLs, project docs. RLS decides who sees what. */
import { useQuery } from "@tanstack/react-query";
import { supabase } from "../../lib/supabase";
import { BUCKET, mimeOf, objectPath, type FileEntity } from "./lib";

export interface Attachment {
  id: string; org_id: string; entity_type: FileEntity; entity_id: string; storage_path: string;
  filename: string; size_bytes: number; mime_type: string; uploaded_by: string | null; contact_id: string | null; shared: boolean; created_at: string;
}
export interface Doc {
  id: string; org_id: string; project_id: string; parent_id: string | null; title: string; body: string;
  created_by: string | null; created_at: string; updated_by: string | null; updated_at: string;
}
export interface DocVersion { id: string; doc_id: string; title: string; body: string; edited_by: string | null; edited_at: string; created_at: string }

const SIGNED_TTL = 600; // seconds; lists re-sign before this runs out

/** Short-lived signed URLs for a set of objects, keyed by path. */
export function useSignedUrls(paths: string[]) {
  return useQuery({
    queryKey: ["files", "signed", paths],
    enabled: paths.length > 0,
    staleTime: (SIGNED_TTL - 120) * 1000,
    refetchInterval: (SIGNED_TTL - 120) * 1000,
    queryFn: async () => {
      const { data, error } = await supabase.storage.from(BUCKET).createSignedUrls(paths, SIGNED_TTL);
      if (error) throw error;
      return new Map(data.filter((x) => x.signedUrl).map((x) => [x.path!, x.signedUrl] as [string, string]));
    },
  });
}

/** A fresh one-minute link that downloads under the original name. */
export async function downloadUrl(a: Attachment) {
  const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(a.storage_path, 60, { download: a.filename });
  if (error) throw error;
  return data.signedUrl;
}

export function useAttachments(entity: FileEntity, id: string) {
  return useQuery({
    queryKey: ["files", "list", entity, id],
    queryFn: async () => {
      const { data, error } = await supabase.from("attachments").select("*")
        .eq("entity_type", entity).eq("entity_id", id).order("created_at", { ascending: true });
      if (error) throw error;
      return data as Attachment[];
    },
  });
}

/** Whether the signed-in user may add files to this entity (the same rule the storage and table policies apply). */
export function useCanAttach(orgId: string, entity: FileEntity, id: string) {
  return useQuery({
    queryKey: ["files", "can", entity, id],
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("files_can_write", { p_org: orgId, p_entity: entity, p_id: id });
      if (error) throw error;
      return data as boolean;
    },
  });
}

/**
 * Upload straight to Storage with XHR (fetch has no upload progress), then record it. If recording fails, the object is removed.
 */
export async function uploadFile(orgId: string, entity: FileEntity, id: string, file: File, onProgress: (ratio: number) => void, signal?: AbortSignal) {
  const mime = mimeOf(file)!;
  const path = objectPath(orgId, entity, id, file.name);
  const { data: s } = await supabase.auth.getSession();
  const base = import.meta.env.VITE_SUPABASE_URL as string;
  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${base}/storage/v1/object/${BUCKET}/${path.split("/").map(encodeURIComponent).join("/")}`);
    xhr.setRequestHeader("Authorization", `Bearer ${s.session?.access_token ?? ""}`);
    xhr.setRequestHeader("apikey", import.meta.env.VITE_SUPABASE_ANON_KEY as string);
    xhr.setRequestHeader("Content-Type", mime);
    xhr.setRequestHeader("x-upsert", "false");
    xhr.setRequestHeader("cache-control", "max-age=3600");
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) return resolve();
      let msg = `Upload failed (${xhr.status})`;
      try { msg = (JSON.parse(xhr.responseText) as { message?: string }).message ?? msg; } catch { /* keep the status */ }
      reject(new Error(msg));
    };
    xhr.onerror = () => reject(new Error("The connection dropped during the upload"));
    xhr.onabort = () => reject(new DOMException("Upload cancelled", "AbortError"));
    signal?.addEventListener("abort", () => xhr.abort());
    xhr.send(file);
  });
  const { error } = await supabase.from("attachments").insert({
    org_id: orgId, entity_type: entity, entity_id: id, storage_path: path, filename: file.name.slice(0, 255), size_bytes: file.size, mime_type: mime,
  });
  if (error) {
    await supabase.storage.from(BUCKET).remove([path]);
    throw error;
  }
}

/** Delete the record first (RLS decides), then the object. */
export async function deleteAttachment(a: Attachment) {
  const { data, error } = await supabase.from("attachments").delete().eq("id", a.id).select("id");
  if (error) throw error;
  if (!data.length) throw new Error("You can't delete this file");
  await supabase.storage.from(BUCKET).remove([a.storage_path]);
}

export function useDocs(projectId: string) {
  return useQuery({
    queryKey: ["files", "docs", projectId],
    queryFn: async () => {
      const { data, error } = await supabase.from("project_docs").select("*").eq("project_id", projectId).order("title");
      if (error) throw error;
      return data as Doc[];
    },
  });
}

export function useDocVersions(docId: string | undefined) {
  return useQuery({
    queryKey: ["files", "versions", docId],
    enabled: !!docId,
    queryFn: async () => {
      const { data, error } = await supabase.from("project_doc_versions").select("*").eq("doc_id", docId!).order("created_at", { ascending: false }).limit(50);
      if (error) throw error;
      return data as DocVersion[];
    },
  });
}

export function useProjectVisible(projectId: string) {
  return useQuery({
    queryKey: ["files", "project-visible", projectId],
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("files_project_visible", { p_project: projectId });
      if (error) throw error;
      return data as boolean;
    },
  });
}

/** Docs on top-level pages first, each followed by its sub-pages. */
export function docTree(docs: Doc[]) {
  const top = docs.filter((d) => !d.parent_id);
  return top.map((d) => ({ doc: d, children: docs.filter((c) => c.parent_id === d.id) }));
}
