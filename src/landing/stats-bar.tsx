import type { FC } from "@hono/hono/jsx";
import type { BlobStats } from "../db/blobs.ts";

function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  const val = bytes / Math.pow(1024, i);
  return `${val % 1 === 0 ? val : val.toFixed(2)} ${units[i]}`;
}

const StatCard: FC<{ label: string; value: string | number }> = (
  { label, value },
) => (
  <div class="flex flex-col gap-2 rounded-card bg-white p-5 sm:p-6">
    <span class="text-sm font-semibold text-slate">{label}</span>
    <span class="buzz-heading break-words text-2xl font-semibold leading-tight tabular-nums sm:text-3xl">{value}</span>
  </div>
);

export const StatsBar: FC<{ stats: BlobStats }> = ({ stats }) => (
  <section>
    <h2 class="mb-4 text-2xl font-semibold">Server stats</h2>
    <div class="grid grid-cols-1 gap-3 sm:grid-cols-3 sm:gap-4">
      <StatCard label="Total blobs" value={stats.blobCount.toLocaleString()} />
      <StatCard label="Storage used" value={formatBytes(stats.totalSize)} />
      <StatCard
        label="Uploads (24h)"
        value={stats.dailyUploads.toLocaleString()}
      />
    </div>
  </section>
);
