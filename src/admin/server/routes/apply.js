const form = document.querySelector("form");
const button = form.querySelector("button");
const status = document.querySelector("[role=status]");
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  button.disabled = true;
  button.textContent = "Waiting for signature…";
  status.textContent = "";
  status.classList.remove("operator-login__alert");
  try {
    if (!globalThis.nostr?.signEvent) throw new Error("Open this page with a Nostr browser signer.");
    const response = await fetch("/api/v1/membership/challenge", { method: "POST" });
    if (!response.ok) throw new Error("Could not obtain a signing challenge.");
    const proof = await response.json();
    const signed = await globalThis.nostr.signEvent({
      kind: proof.kind,
      created_at: Math.floor(Date.now() / 1000),
      content: "",
      tags: [["u", proof.url], ["method", "POST"], ["purpose", proof.purpose], ["challenge", proof.challenge]],
    });
    button.textContent = "Sending request…";
    const result = await fetch("/api/v1/membership", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        event: signed,
        displayName: form.elements.displayName.value.trim(),
        invite: form.elements.invite.value.trim().toLowerCase() || null,
      }),
    });
    const body = await result.json();
    if (result.status === 409 && (body.status === "active" || body.status === "pending")) {
      status.textContent = body.error;
      return;
    }
    if (!result.ok) throw new Error(body.error);
    status.textContent = "Your request is pending administrator approval.";
    form.reset();
  } catch (error) {
    status.classList.add("operator-login__alert");
    status.textContent = error instanceof Error ? error.message : "Could not submit your request.";
  } finally {
    button.disabled = false;
    button.textContent = "Sign and send request";
  }
});
