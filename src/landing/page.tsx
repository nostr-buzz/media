import type { FC } from "@hono/hono/jsx";
import type { Config, StorageRule } from "../config/schema.ts";
import type { IDbHandle } from "../db/handle.ts";
import { Layout } from "./layout.tsx";
import { StatsBar } from "./stats-bar.tsx";
import { ServerInfo } from "./server-info.tsx";
import { UploadIsland } from "./upload-island.tsx";

export const LandingPage: FC<{ db: IDbHandle; config: Config; rules: StorageRule[] }> = async (
  { db, config, rules },
) => {
  const stats = config.landing.showStats ? await db.getStats() : null;
  return (
    <Layout title={config.landing.title}>
      <header class="space-y-3 pt-3 sm:pt-6">
        <h1 class="break-words text-4xl font-semibold leading-none sm:text-6xl" dir="auto">
          {config.landing.title}
        </h1>
        <p class="text-lg text-slate">
          Store and share files using the{" "}
          <a
            href="https://github.com/hzrd149/blossom"
            class="font-semibold text-link underline underline-offset-4 hover:text-ink"
          >
            Blossom
          </a>{" "}
          protocol.
        </p>
      </header>
      {(config.membership.enabled || config.dashboard.enabled) && (
        <section aria-label="Blossom access" class="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-line bg-white p-5 sm:px-6">
          {config.membership.enabled && <p class="min-w-0 text-sm text-slate">Request membership to upload files. An administrator reviews each request.</p>}
          <div class="flex flex-wrap gap-2">
            {config.membership.enabled && (
              <a
                href="/membership"
                class="inline-flex min-h-11 items-center rounded-xl bg-honey px-4 py-2 text-sm font-semibold text-on-honey hover:bg-honey-hover"
              >
                Request membership
              </a>
            )}
            {config.dashboard.enabled && (
              <a href="/admin" class="inline-flex min-h-11 items-center rounded-xl border border-line px-4 py-2 text-sm font-semibold text-ink hover:bg-tint">
                Management console
              </a>
            )}
          </div>
        </section>
      )}
      <UploadIsland
        requireAuth={config.upload.requireAuth}
        uploadEnabled={config.upload.enabled}
        mediaEnabled={config.media.enabled}
        mediaRequireAuth={config.media.requireAuth}
        optimizeByDefault={config.media.enabled && config.media.optimizeByDefault}
        mirrorEnabled={config.mirror.enabled}
        mirrorRequireAuth={config.mirror.requireAuth}
      />
      {stats && <StatsBar stats={stats} />}
      <ServerInfo config={config} rules={rules} />
    </Layout>
  );
};
