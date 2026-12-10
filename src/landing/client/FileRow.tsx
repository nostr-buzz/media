import type { UploadFile } from "./types.ts";
import { FILE_STATUS_LABEL, STATUS_COLOR } from "./status.ts";
import { formatBytes } from "./helpers.ts";

export function FileRow({
  uf,
  onRemove,
  onCopy,
}: {
  key?: string;
  uf: UploadFile;
  onRemove: (id: string) => void;
  onCopy: (url: string) => void;
}) {
  const showProgress = uf.status === "uploading" || uf.status === "retrying" ||
    uf.status === "done";
  const pct = uf.status === "done" ? 100 : uf.progress;
  const hasResultUrl = (uf.status === "done" || uf.status === "exists") &&
    uf.result;

  return (
    <div class="bg-tint rounded-lg px-4 py-3 space-y-2 min-w-0">
      <div class="flex items-center gap-2 min-w-0">
        <span
          class="min-w-0 flex-1 truncate text-sm font-semibold"
          title={uf.file.name}
        >
          {uf.file.name}
        </span>
        <span class="shrink-0 text-xs text-slate tabular-nums whitespace-nowrap">
          {formatBytes(uf.file.size)}
        </span>
        {uf.status === "pending" && (
          <button
            type="button"
            class="shrink-0 text-slate hover:text-red-700 text-sm px-2 py-1 rounded hover:bg-line"
            onClick={() => onRemove(uf.id)}
            title="Remove"
          >
            &#x2715;
          </button>
        )}
      </div>

      {uf.status !== "pending" && (
        <div class="flex items-center gap-2 min-w-0">
          <span
            class={`shrink-0 text-xs font-semibold px-2 py-0.5 rounded ${
              STATUS_COLOR[uf.status]
            }`}
          >
            {FILE_STATUS_LABEL[uf.status]}
            {uf.status === "uploading" && ` ${pct}%`}
          </span>
          {hasResultUrl && (
            <>
              <span class="flex-1 text-xs text-slate font-mono truncate min-w-0">
                {uf.result!.url}
              </span>
              <button
                type="button"
                class="shrink-0 text-xs bg-line hover:bg-slate-300 text-ink px-2 py-0.5 rounded whitespace-nowrap"
                onClick={() => onCopy(uf.result!.url)}
              >
                Copy
              </button>
            </>
          )}
          {uf.status === "skipped" && uf.error && (
            <span class="flex-1 text-xs text-amber-800 min-w-0 break-words">
              {uf.error}
            </span>
          )}
          {uf.status === "error" && uf.error && (
            <span class="flex-1 text-xs text-red-700 min-w-0 break-words">
              {uf.error}
            </span>
          )}
        </div>
      )}

      {showProgress && (
        <div class="w-full bg-line rounded-full h-1.5">
          <div
            class={`h-1.5 rounded-full transition-all duration-200 ${
              uf.status === "done" ? "bg-green-500" : "bg-honey"
            }`}
            style={`width:${pct}%`}
          />
        </div>
      )}
    </div>
  );
}
