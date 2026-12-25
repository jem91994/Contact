// Who this player is on BoredSquad, if they came from there logged in. The site adds
// #pass=… to the address when it sends someone here, or #guest if they're not logged in.

const KEY = 'contact:pass';
const GAME = 'contact'; // its id on BoredSquad
// /test puts several players in one browser, and they can't all be the same person.
const ALONE = !new URLSearchParams(location.search).has('seat');

function keep(pass) {
  try {
    if (pass) localStorage.setItem(KEY, pass);
    else localStorage.removeItem(KEY);
  } catch { /* private browsing: play as a guest */ }
}

const note = location.hash.slice(1);
if (note === 'guest') keep(null);
if (note.startsWith('pass=')) keep(note.slice(5));
if (note) history.replaceState(null, '', location.pathname + location.search);

/** { name, pass }, or null for a guest. Only the site can tell if a pass is real. */
export function account() {
  try {
    const pass = localStorage.getItem(KEY);
    const { name, until } = JSON.parse(atob(pass.split('.')[0].replace(/-/g, '+').replace(/_/g, '/')));
    return ALONE && until > Date.now() ? { name, pass } : null;
  } catch {
    return null;
  }
}

export const beGuest = () => keep(null);

/** The site as this device can reach it: "localhost" would mean the phone itself. */
function onSite(site, path) {
  const url = new URL(path, site);
  if (url.hostname === 'localhost') url.hostname = location.hostname;
  return url.href;
}

/** Logs in on the site and comes straight back, to the same game if there is one. */
export const loginLink = (site, code) => onSite(site, `/play/${GAME}?login${code ? `&room=${code}` : ''}`);
export const leaderboardLink = (site) => onSite(site, `/leaderboard/${GAME}`);
