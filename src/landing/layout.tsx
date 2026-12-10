import type { Child, FC } from "@hono/hono/jsx";

export const Layout: FC<{ title: string; children?: Child }> = (
  { title, children },
) => (
  <html lang="en">
    <head>
      <meta charset="UTF-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1.0" />
      <title>{title}</title>
      <link rel="icon" href="/favicon.ico" sizes="32x32" />
      <link rel="icon" href="/buzz/icon.png" type="image/png" />
      <link rel="apple-touch-icon" href="/buzz/icon.png" />
      <link rel="stylesheet" href="/styles.css" />
      <link rel="stylesheet" href="/buzz/brand.css" />
    </head>
    <body class="min-h-screen bg-mist text-ink antialiased">
      <div class="mx-auto max-w-5xl px-5 sm:px-8">
        <header class="py-6 sm:py-8">
          <a href="/" class="buzz-heading inline-flex items-center gap-3 text-2xl font-extrabold">
            <img src="/buzz/icon.png" alt="" width="40" height="40" class="rounded-xl" />
            <span>
              nostr<span class="text-link">.buzz</span>
            </span>
          </a>
        </header>
        <main class="space-y-8 pb-12 sm:space-y-10 sm:pb-16">{children}</main>
      </div>
    </body>
  </html>
);
