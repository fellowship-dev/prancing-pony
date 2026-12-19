export const connectorOrigin = "https://connector.example.test";
export const innOrigin = "https://inn.example.test";
export const oldOrigin = "https://retired.example.test";
export const owner = "synthetic-owner";
export const ownerCookie = "fixture-owner=one";
export const foreignCookie = "fixture-owner=two";
export const cases = ["recovering", "permanent", "missing", "unrelated", "terminal-only", "exhausted"] as const;
export type Case = typeof cases[number];
export function installation(which: Case) {
  return "app-" + String(cases.indexOf(which) + 1).padStart(20, "0");
}
export function localAccess(which: Case) {
  return "pony_at_" + String(cases.indexOf(which) + 1).padStart(64, "0");
}
