# Blossom administration

nostr.buzz Media has its own administration records, credentials, policies, and quota accounting in its existing SQLite or LibSQL database. The same API can also inspect existing blob owners and content metadata.

## Enable the console and external API

Generate a 256-bit hexadecimal credential with `openssl rand -hex 32`. Store the credential in the operator secret manager. Put the SHA-256 digest of the credential's 64 text characters, with no newline, in a protected, read-only file mounted in the Blossom container. Configure `dashboard.enabled: true`, `dashboard.bootstrapHashFile`, and the public HTTPS hostname in `publicDomain`. Sign in at `/admin`. The session expires in eight hours and is revoked on sign-out.

Existing installations can configure an explicit legacy Basic Auth credential for the browser console. The scoped management API and Swagger UI require bootstrap-digest authentication. When the digest file is configured, browser sign-in uses the session path.

For two-factor login, save a separate randomly generated 20-byte key as Base32 in a protected file, set `dashboard.totpSecretFile`, and register the key in an authenticator with SHA-1, six digits, and a 30-second interval. Use a distinct key for each service. Blossom records the last accepted interval to prevent reuse across restarts.

The versioned API is rooted at `/api/v1/admin`. Fetch the OpenAPI 3.1 document at `/api/v1/admin/openapi.json` using a bearer token with `settings:read`. Sign in to use Swagger UI at `/admin/docs`; the browser loads integrity-pinned Swagger assets from unpkg.

Use **API tokens** in the console to create, rotate, or revoke a token. Mint a scoped API token with the bootstrap credential via `POST /api/v1/admin/api-tokens`. Set `label`, `scopes`, and `ttlSeconds`. Subsequent tokens can only delegate scopes the caller already has. Token rotation retains expiry and revokes the old token. Creation and rotation return the new secret once. Securely store it outside application logs.

When two-factor login is configured, provide a fresh `X-Admin-TOTP` header on requests using the bootstrap credential. Scoped API tokens and established browser sessions have their own expiration and revocation controls.

```sh
curl --fail-with-body -sS https://media.nostr.buzz/api/v1/admin/statistics \
  -H "Authorization: Bearer ${BLOSSOM_API_TOKEN}"
```

```ts
const response = await fetch("https://media.nostr.buzz/api/v1/admin/statistics", {
  headers: { Authorization: `Bearer ${process.env.BLOSSOM_API_TOKEN}` },
});
if (!response.ok) throw new Error(`Blossom API returned ${response.status}`);
const stats = await response.json();
```

```python
import json
import os
from urllib.request import Request, urlopen

request = Request(
    "https://media.nostr.buzz/api/v1/admin/statistics",
    headers={"Authorization": f"Bearer {os.environ['BLOSSOM_API_TOKEN']}"},
)
with urlopen(request, timeout=10) as response:
    stats = json.load(response)
```

The examples use `settings:read`. API responses include a request ID. The `/members` resource represents membership and protocol permissions. The legacy `/users` resource represents the indexed owners of existing blobs. Member quota and logical usage are on `/members/{pubkey}/quota` and `/members/{pubkey}/storage`.

## Membership and storage

Enable `membership.enabled` to require an active member for upload, delete, listing, mirroring, and media requests. The existing BUD-11 tokens and storage rules still apply. Mirroring and media also require upload permission. Listings and ordinary deletes are scoped to the authenticated owner. Endpoint enablement and storage rules are deployment configuration. Verify that operators have seeded approved members and allowed storage rules before enabling protocol writes in production.

Applicants can visit `/membership` and sign a fresh server-specific proof with a Nostr browser signer. Enable `membership.publicRequests` for requests without invitations. To issue a one-time code, open **Membership** in the management console and select **Create invitation**. The API also accepts `POST /api/v1/admin/invitations`. Pending requests require approval.

Built-in and custom membership roles define a maximum set of protocol privileges. Quotas resolve from a member override to a role value, then the configured default. Administrative API access remains independently scoped.

The default total logical quota is 1 GiB, configurable with `membership.defaultQuotaBytes`. Per-user policy can also limit file bytes, total files, upload bytes per UTC day and calendar month, and concurrent storage reservations. Unlimited mode waives byte and file-count quotas while retaining the concurrent-write limit and existing endpoint limits. Each new ownership grant counts its full logical size, including deduplication grants. Shared owners count the same bytes independently. Physical inventory counts the stored object once. The usage ledger tracks successful new grants since managed storage was enabled. Pre-existing ownership contributes to live size and file counts. An optimized upload can include a generated thumbnail when there is room in the same quota. The thumbnail counts as its own blob, and an owner can remove that grant independently.

Blob retrieval remains public content-addressed access. Treat a known SHA-256 as a public locator. Ordinary delete removes only the caller's ownership. With no other owner it also removes the object. The administrative force-delete API and moderation console can remove the content for all owners.

Use `uploadBytesPerMinute` and `downloadBytesPerMinute` to set member or role bandwidth budgets per UTC minute. Upload, mirror and media share the upload budget, including bytes sent on a deduplicated upload. For a signed BUD-11 `get` served by Blossom, the download budget reserves the full response or range before streaming. HEAD, 304, anonymous retrieval and direct S3/CDN responses do not use this budget. Use edge controls for public egress.

## Storage checks

Use `GET /storage/statistics` for physical storage and MIME totals, `GET /storage/orphans` for ownerless metadata, and `GET /storage/integrity?sha256=...` to stream a selected object's bytes and compare its SHA-256 and size with the recorded metadata. Integrity checks are capped at 1 GiB. Use `/storage/policies` to inspect current retention and file rules.

## Back up and restore

Stop the Blossom Compose project before making a coordinated backup. Archive the local database plus its related files and the entire blob directory, or take a consistent LibSQL export and an S3 snapshot with the object layout preserved. Store configuration and bootstrap digest in the operator backup store. Restore into a new volume or isolated bucket and database. Run `PRAGMA integrity_check` and `PRAGMA foreign_key_check`, inspect a shared owner record, download a representative blob, and compare its SHA-256 against the database. Check a known membership and a stored quota before using the restore.

Use the infrastructure repository's service operator script for digest rollback. Rollback requires the paired prior configuration, because an older server does not enforce the new membership and quota settings. Preserve the existing volume and verified backup.
