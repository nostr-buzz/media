import { useEffect, useState } from "@hono/hono/jsx/dom";
import type { Tab } from "./types.ts";
import { UploadForm } from "./UploadForm.tsx";
import { MirrorForm } from "./MirrorForm.tsx";
import { IdentityBar } from "./IdentityBar.tsx";

export function App({
  requireAuth,
  mediaEnabled,
  mediaRequireAuth,
  optimizeByDefault,
  mirrorEnabled,
  mirrorRequireAuth,
}: {
  requireAuth: boolean;
  mediaEnabled: boolean;
  mediaRequireAuth: boolean;
  optimizeByDefault: boolean;
  mirrorEnabled: boolean;
  mirrorRequireAuth: boolean;
}) {
  const [activeTab, setActiveTab] = useState<Tab>("upload");
  // Each tab reports whether it has active items so we can hide server-info
  const [uploadHasItems, setUploadHasItems] = useState(false);
  const [mirrorHasItems, setMirrorHasItems] = useState(false);

  const hasItems = uploadHasItems || mirrorHasItems;

  useEffect(() => {
    const el = document.getElementById("server-info");
    if (!el) return;
    el.style.display = hasItems ? "none" : "";
  }, [hasItems]);

  const tabClass = (tab: Tab) =>
    `rounded-full px-4 py-2 text-sm font-semibold transition-colors ${
      activeTab === tab
        ? "bg-tint text-link"
        : "text-slate hover:bg-tint hover:text-ink"
    }`;

  return (
    <div>
      <IdentityBar />

      {/* Tab bar — only rendered when mirror is enabled */}
      {mirrorEnabled && (
        <div class="flex gap-2 px-4 pt-4 sm:px-6">
          <button
            type="button"
            class={tabClass("upload")}
            aria-pressed={String(activeTab === "upload")}
            onClick={() => setActiveTab("upload")}
          >
            Upload
          </button>
          <button
            type="button"
            class={tabClass("mirror")}
            aria-pressed={String(activeTab === "mirror")}
            onClick={() => setActiveTab("mirror")}
          >
            Mirror
          </button>
        </div>
      )}

      {/* Tab panels */}
      <div hidden={activeTab !== "upload"}>
        <UploadForm
          requireAuth={requireAuth}
          mediaEnabled={mediaEnabled}
          mediaRequireAuth={mediaRequireAuth}
          optimizeByDefault={optimizeByDefault}
          onQueueChange={setUploadHasItems}
        />
      </div>
      {mirrorEnabled && (
        <div hidden={activeTab !== "mirror"}>
          <MirrorForm
            requireAuth={mirrorRequireAuth}
            onQueueChange={setMirrorHasItems}
          />
        </div>
      )}
    </div>
  );
}
