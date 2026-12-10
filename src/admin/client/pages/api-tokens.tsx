import { type FormEvent, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { request } from "../api/client.ts";

const scopes = [
  "users:read",
  "users:write",
  "content:read",
  "content:write",
  "settings:read",
  "settings:write",
  "audit:read",
  "tokens:manage",
];
type StoredToken = {
  id: string;
  label: string;
  scopes: string[];
  expires_at: number;
  revoked_at: number | null;
};
type IssuedToken = { id: string; token?: string };

export function ApiTokensPage() {
  const queryClient = useQueryClient();
  const [offset, setOffset] = useState(0);
  const [secret, setSecret] = useState("");
  const list = useQuery({
    queryKey: ["admin-tokens", offset],
    queryFn: ({ signal }) =>
      request<{ items: StoredToken[] }>(
        "GET",
        `api-tokens?limit=25&offset=${offset}`,
        undefined,
        signal,
      ),
  });
  const update = useMutation({
    mutationFn: ({ path, body }: { path: string; body?: unknown }) =>
      request<IssuedToken>("POST", path, body),
    onSuccess: (result) => {
      setSecret(result.token ?? "");
      void queryClient.invalidateQueries({ queryKey: ["admin-tokens"] });
    },
  });
  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    update.mutate({
      path: "api-tokens",
      body: {
        label: data.get("label"),
        scopes: data.getAll("scope"),
        ttlSeconds: Number(data.get("days")) * 86_400,
      },
    });
  }
  return (
    <div className="space-y-5">
      <h1 className="buzz-heading text-3xl font-bold">API tokens</h1>
      <form className="card bg-base-100 gap-3 p-4 max-w-xl" onSubmit={create}>
        <label className="grid gap-1">
          Token name<input
            className="input w-full"
            name="label"
            maxLength={120}
            required
          />
        </label>
        <label className="grid gap-1">
          Expires in days<input
            className="input w-full"
            type="number"
            name="days"
            min={1}
            max={365}
            defaultValue={30}
            required
          />
        </label>
        <fieldset className="fieldset">
          <legend className="fieldset-legend">Scopes</legend>
          <div className="grid sm:grid-cols-2 gap-3">
            {scopes.map((scope) => (
              <label key={scope} className="flex gap-2 items-center">
                <input
                  className="checkbox"
                  type="checkbox"
                  name="scope"
                  value={scope}
                />
                {scope}
              </label>
            ))}
          </div>
        </fieldset>
        <button
          className="btn btn-primary self-start"
          type="submit"
          disabled={update.isPending}
        >
          Create token
        </button>
      </form>
      {secret && (
        <section className="alert block" role="status">
          <p>Copy this token now. It is shown once.</p>
          <code className="break-all">{secret}</code>
        </section>
      )}
      {update.isError && (
        <p className="alert alert-error" role="alert">{update.error.message}</p>
      )}
      {list.isPending && <p role="status">Loading tokens…</p>}
      {list.isError && <p role="alert">{list.error.message}</p>}
      {list.data && (
        <div className="overflow-x-auto">
          <table className="table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Scopes</th>
                <th>Expires</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {list.data.items.map((token) => {
                const active = token.revoked_at === null &&
                  token.expires_at * 1000 > Date.now();
                return (
                  <tr key={token.id}>
                    <td>{token.label}</td>
                    <td>{token.scopes.join(", ")}</td>
                    <td>
                      {new Date(token.expires_at * 1000).toLocaleString()}
                    </td>
                    <td className="whitespace-nowrap">
                      {active
                        ? ["rotate", "revoke"].map((action) => (
                          <button
                            key={action}
                            className="btn btn-ghost btn-sm capitalize"
                            disabled={update.isPending}
                            type="button"
                            onClick={() => {
                              if (
                                confirm(
                                  `${
                                    action === "rotate" ? "Rotate" : "Revoke"
                                  } ${token.label}?`,
                                )
                              ) {
                                update.mutate({
                                  path: `api-tokens/${token.id}/${action}`,
                                });
                              }
                            }}
                          >
                            {action}
                          </button>
                        ))
                        : token.revoked_at
                        ? "Revoked"
                        : "Expired"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {list.data.items.length === 0 && <p>No API tokens.</p>}
          <div className="flex gap-2 mt-2">
            <button
              className="btn"
              type="button"
              disabled={offset === 0}
              onClick={() => setOffset(offset - 25)}
            >
              Previous
            </button>
            <button
              className="btn"
              type="button"
              disabled={list.data.items.length < 25}
              onClick={() => setOffset(offset + 25)}
            >
              Next
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
