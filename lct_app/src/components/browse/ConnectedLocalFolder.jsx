import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { FileAudio, FileText, FolderOpen, RefreshCw, Unlink } from "lucide-react";
import { readThreadsFile } from "../../services/threadsArtifact";
import {
  clearConnectedFolderHandle,
  formatBytes,
  loadConnectedFolderHandle,
  queryFolderPermission,
  requestFolderPermission,
  saveConnectedFolderHandle,
  scanLocalFolder,
  supportsLocalFolderPicker,
} from "../../services/localFolderLibrary";

function formatModified(ms) {
  if (!ms) return "";
  const date = new Date(ms);
  const now = new Date();
  const diffMs = now - date;
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMs / 3600000);
  if (diffMins < 1) return "just now";
  if (diffMins < 60) return `${diffMins}m ago`;
  if (diffHours < 24) return `${diffHours}h ago`;
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: date.getFullYear() !== now.getFullYear() ? "numeric" : undefined,
  });
}

/**
 * Lets Chromium users connect a local folder (such as TalkMap's sessions folder)
 * and browse paired `.threads` + audio files directly inside `/browse`.
 */
export default function ConnectedLocalFolder() {
  const navigate = useNavigate();
  const supported = supportsLocalFolderPicker();
  const [handle, setHandle] = useState(null);
  const [permission, setPermission] = useState("idle"); // idle | prompt | granted
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(false);
  const [openingKey, setOpeningKey] = useState(null);
  const [error, setError] = useState("");

  const refresh = useCallback(async (targetHandle) => {
    if (!targetHandle) return;
    setLoading(true);
    setError("");
    try {
      const scanned = await scanLocalFolder(targetHandle);
      setItems(scanned);
    } catch (scanError) {
      setError(`Could not read folder "${targetHandle.name}": ${String(scanError?.message || scanError)}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!supported) return undefined;
    let cancelled = false;
    loadConnectedFolderHandle()
      .then(async (saved) => {
        if (cancelled || !saved) return;
        setHandle(saved);
        const state = await queryFolderPermission(saved);
        if (cancelled) return;
        if (state === "granted") {
          setPermission("granted");
          await refresh(saved);
        } else {
          setPermission("prompt");
        }
      })
      .catch(() => { /* IndexedDB unavailable or no saved folder */ });
    return () => { cancelled = true; };
  }, [supported, refresh]);

  if (!supported) return null;

  const connectFolder = async () => {
    setError("");
    try {
      const picked = await window.showDirectoryPicker({ id: "lct-local-folder", mode: "read" });
      await saveConnectedFolderHandle(picked);
      setHandle(picked);
      setPermission("granted");
      await refresh(picked);
    } catch (pickError) {
      if (pickError?.name === "AbortError") return;
      setError(`Could not connect folder: ${String(pickError?.message || pickError)}`);
    }
  };

  const reconnectFolder = async () => {
    if (!handle) return;
    setError("");
    const state = await requestFolderPermission(handle);
    if (state === "granted") {
      setPermission("granted");
      await refresh(handle);
    } else {
      setError(`Permission was not granted for "${handle.name}".`);
    }
  };

  const disconnectFolder = async () => {
    setError("");
    try {
      await clearConnectedFolderHandle();
    } catch { /* best effort */ }
    setHandle(null);
    setPermission("idle");
    setItems([]);
  };

  const openItem = async (item) => {
    setError("");
    setOpeningKey(item.key);
    try {
      if (item.threadsHandle) {
        const threadsFile = await item.threadsHandle.getFile();
        const threadsBundle = await readThreadsFile(threadsFile);
        const audioFile = item.audioHandle ? await item.audioHandle.getFile() : null;
        navigate("/view", {
          state: {
            threadsBundle,
            sourceName: threadsFile.name,
            ...(audioFile ? { audioFile } : {}),
          },
        });
      } else if (item.audioHandle) {
        const audioFile = await item.audioHandle.getFile();
        navigate("/import-audio", { state: { audioFile } });
      }
    } catch (openError) {
      setError(`Could not open "${item.title}": ${String(openError?.message || openError)}`);
    } finally {
      setOpeningKey(null);
    }
  };

  return (
    <section aria-label="Connected local folder" className="mx-auto mb-8 max-w-2xl">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="text-[10px] font-medium uppercase tracking-[0.22em] text-slate-400">
            Local folder
          </p>
          <h2 className="mt-1 text-base font-semibold text-slate-800">
            {handle ? handle.name : "TalkMap & local folders"}
          </h2>
        </div>
        <div className="flex items-center gap-1.5">
          {handle && permission === "granted" && (
            <button
              type="button"
              onClick={() => refresh(handle)}
              disabled={loading}
              className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 transition hover:bg-slate-50 hover:text-slate-900 disabled:opacity-50"
            >
              <RefreshCw size={13} aria-hidden="true" className={loading ? "animate-spin" : ""} />
              Refresh
            </button>
          )}
          <button
            type="button"
            onClick={connectFolder}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition hover:bg-slate-50 hover:text-slate-900"
          >
            <FolderOpen size={13} aria-hidden="true" />
            {handle ? "Change folder" : "Connect folder"}
          </button>
          {handle && (
            <button
              type="button"
              onClick={disconnectFolder}
              aria-label={`Disconnect ${handle.name}`}
              className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-500 transition hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"
            >
              <Unlink size={13} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {error && (
        <p role="alert" className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          {error}
        </p>
      )}

      {!handle ? (
        <div className="rounded-xl border border-dashed border-slate-200 bg-white px-5 py-5 text-left">
          <p className="text-sm font-medium text-slate-700">Browse a folder from this computer</p>
          <p className="mt-1 text-xs leading-5 text-slate-500">
            Connect TalkMap&apos;s sessions folder (e.g.{" "}
            <code className="rounded bg-slate-100 px-1 py-0.5 text-[11px] text-slate-700">
              ~/Library/Application Support/TalkMap/sessions
            </code>
            ) or any folder with <code className="text-[11px]">.threads</code> and audio files. Nothing is uploaded; files stay on your disk.
          </p>
        </div>
      ) : permission === "prompt" ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3">
          <p className="text-xs text-amber-900">
            Folder <span className="font-semibold">{handle.name}</span> is saved. Allow read access to list its conversations.
          </p>
          <button
            type="button"
            onClick={reconnectFolder}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-slate-700"
          >
            Reconnect {handle.name}
          </button>
        </div>
      ) : loading && items.length === 0 ? (
        <p className="py-4 text-sm text-slate-400">Scanning {handle.name}…</p>
      ) : items.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-200 bg-white px-5 py-5 text-center">
          <p className="text-sm font-medium text-slate-600">No .threads or audio files found in {handle.name}</p>
          <p className="mt-1 text-xs text-slate-400">
            Select a folder containing .threads bundles or .wav / .m4a / .mp3 recordings.
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          {items.map((item) => {
            const busy = openingKey === item.key;
            const meta = [
              formatModified(item.updatedAt),
              item.threadsHandle
                ? item.nodeCount
                  ? `${item.nodeCount} nodes`
                  : item.utteranceCount
                    ? `${item.utteranceCount} turns`
                    : ".threads"
                : "Audio only · click to import",
              item.audioHandle ? `${item.audioExt || "Audio"} ${formatBytes(item.audioBytes)}`.trim() : "",
            ].filter(Boolean);
            return (
              <button
                key={item.key}
                type="button"
                disabled={busy}
                onClick={() => openItem(item)}
                className="flex min-h-11 w-full items-center gap-3 rounded-lg border border-slate-100 bg-white px-4 py-3 text-left transition hover:border-slate-200 hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:ring-offset-2 disabled:opacity-60"
              >
                <span className="shrink-0 text-slate-400">
                  {item.threadsHandle ? <FileText size={16} aria-hidden="true" /> : <FileAudio size={16} aria-hidden="true" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-slate-800">
                    {busy ? `Opening ${item.title}…` : item.title}
                  </span>
                  <span className="mt-0.5 block truncate text-[11px] text-slate-400">
                    {meta.join(" · ")}
                  </span>
                </span>
                <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-600">
                  {item.threadsHandle ? (item.audioHandle ? "Map + Audio" : "Map") : "Import audio"}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
