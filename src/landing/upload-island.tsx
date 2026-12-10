import type { FC } from "@hono/hono/jsx";

/**
 * SSR island mount point for the client-side upload form.
 * Renders a placeholder div that @hono/hono/jsx/dom hydrates at runtime.
 * Server config is passed as data-* attributes so the client bundle
 * can read it without a separate API call.
 */
export const UploadIsland: FC<{
  requireAuth: boolean;
  uploadEnabled: boolean;
  mediaEnabled: boolean;
  mediaRequireAuth: boolean;
  optimizeByDefault: boolean;
  mirrorEnabled: boolean;
  mirrorRequireAuth: boolean;
}> = (
  {
    requireAuth,
    uploadEnabled,
    mediaEnabled,
    mediaRequireAuth,
    optimizeByDefault,
    mirrorEnabled,
    mirrorRequireAuth,
  },
) => (
  <section>
    <h2 class="mb-4 text-2xl font-semibold">Upload</h2>
    {uploadEnabled
      ? (
        <div>
          <div
            id="upload-root"
            data-require-auth={String(requireAuth)}
            data-media-enabled={String(mediaEnabled)}
            data-media-require-auth={String(mediaRequireAuth)}
            data-optimize-by-default={String(mediaEnabled && optimizeByDefault)}
            data-mirror-enabled={String(mirrorEnabled)}
            data-mirror-require-auth={String(mirrorRequireAuth)}
            class="rounded-card bg-white"
          >
            {/* Static fallback shown before JS loads */}
            <div class="p-6 flex items-center justify-center min-h-40">
              <p class="text-sm text-slate">Loading upload form...</p>
            </div>
          </div>
          <script src="/client.js" defer />
        </div>
      )
      : (
        <div class="rounded-card bg-white p-8 text-center">
          <p class="text-sm text-slate">
            Uploads are disabled on this server.
          </p>
        </div>
      )}
  </section>
);
