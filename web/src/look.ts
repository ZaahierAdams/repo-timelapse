// Which version of the app to show: the current one, or the classic one (the version before the
// sound-and-effects update), which is built from the `classic` branch and served from ./classic/.
// The choice is remembered on this browser; both versions share the same sign-in.
export type Look = "new" | "classic";
const KEY = "rt-look";
/** the main app's base path, from either version */
export const HOME = import.meta.env.BASE_URL.replace(/classic\/$/, "");

export function getLook(): Look {
  try { return localStorage.getItem(KEY) === "classic" ? "classic" : "new"; } catch { return "new"; }
}
export function setLook(l: Look) {
  try { localStorage.setItem(KEY, l); } catch { /* private mode: switch for this visit only */ }
}
/** remember the choice and open that version, keeping the current link's hash */
export function goLook(l: Look) {
  setLook(l);
  const search = new URLSearchParams(location.search);
  search.delete("code"); search.delete("state");
  const q = search.toString();
  location.replace(`${l === "classic" ? `${HOME}classic/` : HOME}${q ? `?${q}` : ""}${location.hash}`);
}
