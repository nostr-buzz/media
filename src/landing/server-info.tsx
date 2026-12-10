import type { FC } from "@hono/hono/jsx";
import type { Config, StorageRule } from "../config/schema.ts";

function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  const val = bytes / Math.pow(1024, i);
  return `${val % 1 === 0 ? val : val.toFixed(2)} ${units[i]}`;
}

export const ServerInfo: FC<{ config: Config; rules: StorageRule[] }> = ({ config, rules }) => {
  const { upload, media } = config;
  const allowedTypes = rules.length > 0 ? [...new Set(rules.map((r) => r.type))] : ["All types accepted"];

  return (
    <section id="server-info">
      <h2 class="mb-4 text-2xl font-semibold">Server info</h2>
      <div class="space-y-4 rounded-card bg-white p-5 sm:p-6">
        {/* Upload section */}
        <div class="flex items-center justify-between">
          <span class="text-slate text-sm">Max upload size</span>
          <span class="font-mono">
            {formatBytes(upload.maxSize)}
          </span>
        </div>
        <div class="flex items-center justify-between">
          <span class="text-slate text-sm">Authentication</span>
          {upload.requireAuth
            ? (
              <span class="bg-yellow-100 text-yellow-800 text-xs font-semibold px-2 py-1 rounded">
                Required
              </span>
            )
            : (
              <span class="bg-green-100 text-green-800 text-xs font-semibold px-2 py-1 rounded">
                Open
              </span>
            )}
        </div>
        <div class="flex items-start justify-between gap-4">
          <span class="text-slate text-sm shrink-0">Accepted types</span>
          <div class="flex flex-wrap gap-1 justify-end">
            {allowedTypes.map((t) => (
              <span class="bg-tint text-ink text-xs font-mono px-2 py-0.5 rounded">
                {t}
              </span>
            ))}
          </div>
        </div>

        {/* Divider */}
        <div class="border-t border-line" />

        {/* Media optimization section */}
        <div class="flex items-center justify-between">
          <span class="text-slate text-sm">Media optimization</span>
          {media.enabled
            ? (
              <span class="bg-tint text-link text-xs font-semibold px-2 py-1 rounded">
                Enabled
              </span>
            )
            : (
              <span class="bg-tint text-slate text-xs font-semibold px-2 py-1 rounded">
                Disabled
              </span>
            )}
        </div>
        {media.enabled && (
          <>
            <div class="flex items-center justify-between">
              <span class="text-slate text-sm">Media auth</span>
              {media.requireAuth
                ? (
                  <span class="bg-yellow-100 text-yellow-800 text-xs font-semibold px-2 py-1 rounded">
                    Required
                  </span>
                )
                : (
                  <span class="bg-green-100 text-green-800 text-xs font-semibold px-2 py-1 rounded">
                    Open
                  </span>
                )}
            </div>
            <div class="flex items-center justify-between">
              <span class="text-slate text-sm">Max media size</span>
              <span class="font-mono">
                {formatBytes(media.maxSize)}
              </span>
            </div>
            <div class="flex items-start justify-between gap-4">
              <span class="shrink-0 text-sm text-slate">Image output</span>
              <span class="text-right font-mono text-xs">
                {media.image.outputFormat} · {media.image.maxWidth}×{media.image.maxHeight} · q{media.image.quality}
                {media.image.progressive ? " · progressive" : ""}
                {` · ${media.image.fps}fps`}
              </span>
            </div>
            <div class="flex items-start justify-between gap-4">
              <span class="shrink-0 text-sm text-slate">Video output</span>
              <span class="text-right font-mono text-xs">
                {media.video.format} · {media.video.videoCodec} · {media.video.audioCodec} · {media.video.maxHeight}p ·{" "}
                {media.video.maxFps}fps · q{media.video.quality}
              </span>
            </div>
          </>
        )}
      </div>
    </section>
  );
};
