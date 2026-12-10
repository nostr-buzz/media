import { type FormEvent, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { request } from "../api/client.ts";
import { CopyButton } from "../components/ui.tsx";

type Member = {
  pubkey: string;
  npub: string;
  status: string;
  role: string;
  displayName: string;
  notes: string;
  permissions: string[];
  expiresAt: number | null;
  quota: { totalBytes: number | null; unlimited: boolean };
};
type MemberPage = { items: Member[] };
const limit = 25;
const permissions = ["upload", "mirror", "media", "list", "delete"];
const statuses = ["pending", "active", "suspended", "blocked", "rejected"];

function InvitationForm() {
  const invitation = useMutation({
    mutationFn: (body: { pubkey: string | null; ttlSeconds: number }) =>
      request<{ code: string; expiresAt: number }>("POST", "invitations", body),
    gcTime: 0,
  });

  function issue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (invitation.isPending) return;
    const fields = new FormData(event.currentTarget);
    invitation.mutate({
      pubkey: String(fields.get("pubkey") ?? "").trim() || null,
      ttlSeconds: Number(fields.get("ttlSeconds")),
    });
  }

  return (
    <form className="card bg-base-100 p-4 gap-4 max-w-2xl" onSubmit={issue}>
      <div className="space-y-1">
        <h2 className="text-xl font-semibold">Create an invitation</h2>
        <p className="text-sm text-base-content/75">
          Share the one-time code with the person you want to invite. Their
          request still needs approval.
        </p>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
        <label className="grid gap-1">
          Nostr public key (optional)
          <input
            className="input w-full min-w-0"
            name="pubkey"
            placeholder="npub… or hex public key"
            maxLength={70}
            dir="ltr"
            disabled={invitation.isPending}
          />
        </label>
        <label className="grid gap-1">
          Expires in
          <select
            className="select w-full"
            name="ttlSeconds"
            defaultValue="86400"
            disabled={invitation.isPending}
          >
            <option value="3600">1 hour</option>
            <option value="86400">24 hours</option>
            <option value="604800">7 days</option>
          </select>
        </label>
      </div>
      {invitation.error && (
        <p role="alert" className="text-sm text-error">
          {invitation.error.message}
        </p>
      )}
      <div>
        <button
          type="submit"
          className="btn btn-primary"
          disabled={invitation.isPending}
        >
          {invitation.isPending ? "Creating…" : "Create invitation"}
        </button>
      </div>
      {invitation.data && (
        <div className="space-y-3 rounded-box border border-base-300 p-3">
          <p role="status" className="text-sm">
            Invitation created. Copy the code before leaving this page.
          </p>
          <p className="text-sm text-base-content/75">
            Expires{" "}
            {new Date(invitation.data.expiresAt * 1000).toLocaleString()}.
          </p>
          <label className="grid gap-1">
            Invitation code
            <textarea
              className="textarea w-full font-mono"
              dir="ltr"
              readOnly
              rows={2}
              value={invitation.data.code}
            />
          </label>
          <div className="flex flex-wrap gap-2">
            <CopyButton
              value={invitation.data.code}
              label="Copy code"
              className="btn btn-outline"
            />
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => invitation.reset()}
            >
              Dismiss
            </button>
          </div>
        </div>
      )}
    </form>
  );
}

export function MembersPage() {
  const cache = useQueryClient();
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<Member | null>(null);
  const [notice, setNotice] = useState("");
  const [search, setSearch] = useState("");
  const list = useQuery({
    queryKey: ["memberships", status, page],
    queryFn: ({ signal }) =>
      request<MemberPage>(
        "GET",
        `members?limit=${limit}&offset=${page * limit}${
          status ? `&status=${status}` : ""
        }`,
        undefined,
        signal,
      ),
  });
  const roles = useQuery({
    queryKey: ["membership-roles"],
    queryFn: ({ signal }) =>
      request<{ items: { name: string; label: string }[] }>(
        "GET",
        "roles",
        undefined,
        signal,
      ),
  });
  const mutation = useMutation({
    mutationFn: (
      { method, path, body }: { method: string; path: string; body?: unknown },
    ) => request<Member>(method, path, body),
    onSuccess: () => {
      setNotice("Membership saved.");
      setSelected(null);
      void cache.invalidateQueries({ queryKey: ["memberships"] });
    },
    onError: (error) => setNotice(error.message),
  });

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const key = (selected?.pubkey || String(data.get("key"))).trim();
    const name = String(data.get("name"));
    const notes = String(data.get("notes"));
    const quota = String(data.get("totalBytes"));
    const expires = String(data.get("expires"));
    mutation.mutate({
      method: "PUT",
      path: `members/${encodeURIComponent(key)}`,
      body: {
        status: selected?.status ?? "pending",
        role: String(data.get("role") ?? "member"),
        displayName: name,
        notes,
        permissions: data.getAll("permissions"),
        expiresAt: expires
          ? Math.floor(new Date(expires).valueOf() / 1000)
          : null,
        quota: {
          ...selected?.quota,
          totalBytes: quota ? Number(quota) : null,
          unlimited: data.has("unlimited"),
        },
      },
    });
  };

  const transition = (member: Member, action: string) => {
    if (
      !confirm(
        `${action[0].toUpperCase() + action.slice(1)} ${
          member.displayName || member.npub
        }?`,
      )
    ) return;
    const resource = action === "approve" || action === "reject"
      ? "membership-requests"
      : "members";
    mutation.mutate({
      method: "POST",
      path: `${resource}/${member.pubkey}/${action}`,
    });
  };

  return (
    <div className="space-y-5">
      <h1 className="buzz-heading text-3xl font-bold">Membership</h1>
      <p>
        <a className="link link-accent" href="/membership">
          Public membership request page
        </a>
      </p>
      <InvitationForm />
      <form
        key={selected?.pubkey ?? "new"}
        className="card bg-base-100 p-4 gap-4 max-w-2xl"
        onSubmit={submit}
      >
        <h2 className="text-xl font-semibold">
          {selected ? "Edit membership" : "Register a member"}
        </h2>
        <label className="grid gap-1">
          Nostr public key
          <input
            className="input w-full"
            required
            name="key"
            maxLength={70}
            defaultValue={selected?.npub}
            readOnly={!!selected}
          />
        </label>
        <label className="grid gap-1">
          Display name
          <input
            className="input w-full"
            name="name"
            maxLength={120}
            defaultValue={selected?.displayName}
          />
        </label>
        <label className="grid gap-1">
          Administrative notes
          <textarea
            className="textarea w-full"
            name="notes"
            maxLength={2000}
            defaultValue={selected?.notes}
          />
        </label>
        <label className="grid gap-1">
          Role
          <select
            className="select w-full"
            name="role"
            defaultValue={selected?.role ?? "member"}
          >
            {(roles.data?.items ?? [{ name: "member", label: "Member" }]).map((
              role,
            ) => <option key={role.name} value={role.name}>{role.label}
            </option>)}
          </select>
        </label>
        <fieldset className="fieldset">
          <legend className="fieldset-legend">Permissions</legend>
          <div className="flex flex-wrap gap-3">
            {permissions.map((permission) => (
              <label className="flex items-center gap-2" key={permission}>
                <input
                  className="checkbox"
                  type="checkbox"
                  name="permissions"
                  value={permission}
                  defaultChecked={selected?.permissions.includes(permission) ??
                    permission === "upload"}
                />
                {permission}
              </label>
            ))}
          </div>
        </fieldset>
        <label className="grid gap-1">
          Total storage quota in bytes
          <input
            className="input w-full"
            name="totalBytes"
            type="number"
            min="0"
            step="1"
            placeholder="Use the default quota"
            defaultValue={selected?.quota.totalBytes ?? ""}
          />
        </label>
        <label className="flex items-center gap-2">
          <input
            className="checkbox"
            type="checkbox"
            name="unlimited"
            defaultChecked={selected?.quota.unlimited}
          />{" "}
          Unlimited quota
        </label>
        <label className="grid gap-1">
          Expiration date
          <input
            className="input w-full"
            name="expires"
            type="date"
            defaultValue={selected?.expiresAt
              ? new Date(selected.expiresAt * 1000).toISOString().slice(0, 10)
              : ""}
          />
        </label>
        <div className="flex gap-2">
          <button
            className="btn btn-primary"
            disabled={mutation.isPending}
            type="submit"
          >
            Save membership
          </button>
          {selected && (
            <button
              className="btn btn-ghost"
              type="button"
              onClick={() => setSelected(null)}
            >
              Cancel
            </button>
          )}
        </div>
      </form>
      <div className="flex flex-wrap gap-4 items-end">
        <label className="grid gap-1">
          Status
          <select
            className="select"
            value={status}
            onChange={(event) => {
              setStatus(event.currentTarget.value);
              setPage(0);
            }}
          >
            <option value="">All statuses</option>
            {statuses.map((item) => <option key={item}>{item}</option>)}
          </select>
        </label>
        <label className="grid gap-1">
          Find on this page
          <input
            className="input"
            type="search"
            value={search}
            onChange={(event) => setSearch(event.currentTarget.value)}
          />
        </label>
      </div>
      {list.isPending && <p role="status">Loading members…</p>}
      {list.isError && <p role="alert">{list.error.message}</p>}
      {list.data && (
        <div className="overflow-x-auto">
          <table className="table">
            <thead>
              <tr>
                <th>Member</th>
                <th>Status</th>
                <th>Permissions</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {list.data.items.filter((member) =>
                [member.pubkey, member.npub, member.displayName].some((value) =>
                  value.toLowerCase().includes(search.toLowerCase())
                )
              ).map((member) => (
                <tr key={member.pubkey}>
                  <td>
                    <strong>{member.displayName || "Unnamed member"}</strong>
                    <span
                      className="block max-w-64 truncate"
                      title={member.npub}
                    >
                      {member.npub}
                    </span>
                  </td>
                  <td>{member.status}</td>
                  <td>{member.permissions.join(", ") || "None"}</td>
                  <td className="whitespace-nowrap">
                    <button
                      className="btn btn-ghost btn-sm"
                      type="button"
                      onClick={() => setSelected(member)}
                    >
                      Edit
                    </button>
                    {(member.status === "pending"
                      ? ["approve", "reject", "block"]
                      : member.status === "active"
                      ? ["suspend", "block"]
                      : member.status === "suspended"
                      ? ["activate", "block"]
                      : []).map((action) => (
                        <button
                          className="btn btn-ghost btn-sm capitalize"
                          type="button"
                          key={action}
                          disabled={mutation.isPending}
                          onClick={() => transition(member, action)}
                        >
                          {action}
                        </button>
                      ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {list.data.items.length === 0 && (
            <p>No memberships match this status.</p>
          )}
          <div className="flex gap-2 mt-2">
            <button
              className="btn"
              type="button"
              disabled={page === 0}
              onClick={() => setPage(page - 1)}
            >
              Previous
            </button>
            <button
              className="btn"
              type="button"
              disabled={list.data.items.length < limit}
              onClick={() => setPage(page + 1)}
            >
              Next
            </button>
          </div>
        </div>
      )}
      <div role="status" className="toast toast-end">
        {notice && (
          <div className="alert">
            <span>{notice}</span>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setNotice("")}
            >
              Dismiss
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
