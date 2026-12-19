import AUTHORIZATION_PAGE from "../../docs/authorize.html";
import { SENDER_NAME } from "../../start/src/mail.ts";

export const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (character) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[character]);

export const PRIVATE = { "cache-control": "no-store", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff" };

const style = AUTHORIZATION_PAGE.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? "";
const css = new TextEncoder().encode(style);
const cssHash = crypto.subtle.digest("SHA-256", css).then((digest) => btoa(String.fromCharCode(...new Uint8Array(digest))));

function formTargets(callbackOrigin: string, targets = "https:"): string {
  const loopback = /^http:\/\/(?:127\.0\.0\.1|localhost)(?::[0-9]+)?$/.test(callbackOrigin) ? " " + callbackOrigin : "";
  return ["'self'", targets, loopback.trim()].filter(Boolean).join(" ");
}

export async function page(title: string, content: string, status = 200, cookie = "", callbackOrigin = ""): Promise<Response> {
  const headers = {
    ...PRIVATE, "referrer-policy": "same-origin", "content-type": "text/html; charset=utf-8",
    "content-security-policy": `default-src 'none'; style-src 'sha256-${await cssHash}'; form-action ${formTargets(callbackOrigin)}; frame-ancestors 'none'; base-uri 'none'`,
    ...(cookie ? { "set-cookie": cookie } : {}),
  };
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="robots" content="noindex"><title>${escapeHtml(title)}</title><style>${style}</style></head><body><main><h1>${escapeHtml(title)}</h1>${content}</main></body></html>`, { status, headers });
}

export function accountPage(title: string, content: string, status: number): Response {
  const headers = {
    ...PRIVATE, "referrer-policy": "strict-origin", "content-type": "text/html; charset=utf-8",
    "content-security-policy": "default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
  };
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="robots" content="noindex"><link rel="icon" href="/icon.svg" type="image/svg+xml"><title>${escapeHtml(title)} · ${SENDER_NAME}</title><link rel="stylesheet" href="/app/page.css"></head><body><main class="home-account"><section class="pony-card"><p class="home-brand"><img src="/pony-horseshoe.svg" alt="" width="56" height="56">${SENDER_NAME}</p><h1>${escapeHtml(title)}</h1>${content}</section></main></body></html>`, { status, headers });
}

export function connectPage(title: string, content: string, callbackOrigin = "", status = 200, profile = "", cookie = ""): Response {
  const name = escapeHtml(title);
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark">
<meta name="robots" content="noindex"><title>${name} · The Prancing Pony</title>
<link rel="icon" href="/icon.svg"><link rel="stylesheet" href="/app/page.css">
</head><body><main class="home-account"><section class="pony-card${profile ? " home-connect" : ""}" aria-labelledby="connect-title">
${profile || '<img class="home-account-mark" src="/pony-horseshoe.svg" alt="The Prancing Pony" width="48" height="48">'}
<div class="home-connect-body"><h1 id="connect-title">${name}</h1>${content}</div></section></main></body></html>`, {
    status,
    headers: {
      ...PRIVATE, "referrer-policy": "same-origin", "content-type": "text/html; charset=utf-8",
      "content-security-policy": `default-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; form-action ${formTargets(callbackOrigin, /^https:\/\/[^\s;]+$/.test(callbackOrigin) ? callbackOrigin : "")}; frame-ancestors 'none'; base-uri 'none'`,
      ...(cookie ? { "set-cookie": cookie } : {}),
    },
  });
}

export const paragraph = (words: string): string => "<p>" + escapeHtml(words) + "</p>";
export const heading = (words: string): string => "<h2>" + escapeHtml(words) + "</h2>";
export const link = (address: string, words: string): string => `<p><a href="${escapeHtml(address)}">${escapeHtml(words)}</a></p>`;
export const agentConnectionScope = paragraph("This lets Codex manage the agent connection. It grants no room or chat access.");

export function newAgentForm(request: string, draft: string): string {
  return `<form method="post" action="/workspaces/agent" data-new-agent>
<input type="hidden" name="request" value="${escapeHtml(request)}">
<input type="hidden" name="action" value="create">
<label for="pony-agent-username">Agent username</label>
<input id="pony-agent-username" class="field" name="username" value="${escapeHtml(draft)}" maxlength="40"
  aria-describedby="pony-agent-hint" required>
<p id="pony-agent-hint">Suggested for Codex. You can change it.</p>
<button class="pony-button" data-kind="primary" type="submit">Review connection</button></form>`;
}

export function form(action: "/workspaces/connect" | "/workspaces/revoke" | "/workspaces/home/consent" | "/workspaces/agent" | "/workspaces/agents" | "/workspaces/home/seat-link" | "/workspaces/owner-review" | "/workspaces/owner-review/room", values: Record<string, string>, label: string, appearance: "primary" | "field" | "quiet" = "quiet"): string {
  const fields = Object.entries(values).map(([key, value]) => `<input type="hidden" name="${escapeHtml(key)}" value="${escapeHtml(value)}">`).join("");
  const button = appearance === "primary" ? 'class="pony-button" data-kind="primary"' : `class="${appearance}"`;
  return `<form method="post" action="${action}">${fields}<button ${button} type="submit">${escapeHtml(label)}</button></form>`;
}


export function seatLinkProofForm(request: string): string {
  return `<form method="post" action="/workspaces/home/seat-link"><input type="hidden" name="request" value="${escapeHtml(request)}"><label>Proof from the pilot operator <textarea name="proof" required maxlength="2048"></textarea></label><button class="quiet" type="submit">Review seat link</button></form>`;
}
