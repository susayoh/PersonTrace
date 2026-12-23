/**
 * Bundled username-presence dataset (WhatsMyName-style).
 *
 * Every entry points at a FIXED, known public host — the only variable part
 * is the sanitized handle substituted into the template. User input can never
 * choose the host, which keeps these checks outside SSRF territory: there is
 * no user-supplied URL anywhere in this flow.
 *
 * Detection rules, in order of reliability:
 *  - 'api'    : a public JSON API; `foundWhen`/`notFoundWhen` substrings are
 *               matched against the (capped) response body.
 *  - 'string' : profile page HTML contains a marker only present when the
 *               account exists (or a marker only present when it does not).
 *  - 'status' : HTTP 200 = exists, 404 = does not. Only used for sites known
 *               to return a real 404 for missing profiles.
 *
 * Sites that require login, serve bot-walls to everyone, or return 200 for
 * missing profiles (Instagram, Facebook, LinkedIn, X profile pages, TikTok)
 * are deliberately NOT in this dataset — a checker that guesses is worse
 * than no checker. Those platforms are covered by search queries instead.
 *
 * To add a site: append an entry, keep the host fixed, pick the most
 * reliable detection rule available, and add a fixture case in
 * coverage.test.ts. See COVERAGE_SUMMARY.md.
 */

export type SiteCategory =
  | 'developer'
  | 'social'
  | 'creator'
  | 'gaming'
  | 'professional'
  | 'academic'
  | 'community';

export interface UsernameSite {
  name: string;
  category: SiteCategory;
  /** Human-facing profile URL template; `{handle}` is substituted. */
  profileUrl: string;
  /** URL actually fetched; defaults to profileUrl. Fixed host, always. */
  checkUrl?: string;
  detection: 'api' | 'string' | 'status';
  /** Body substring that proves existence (api/string detection). */
  foundWhen?: string;
  /** Body substring that proves non-existence (api/string detection). */
  notFoundWhen?: string;
  /** Handle must match this to be checkable on this site (e.g. subdomains). */
  handlePattern?: RegExp;
}

const SUBDOMAIN_HANDLE = /^[a-z0-9][a-z0-9-]{0,62}$/i;

export const USERNAME_SITES: UsernameSite[] = [
  // ---- Developer ----
  { name: 'Codeberg', category: 'developer', profileUrl: 'https://codeberg.org/{handle}', detection: 'status' },
  { name: 'Bitbucket', category: 'developer', profileUrl: 'https://bitbucket.org/{handle}/', detection: 'status' },
  { name: 'SourceHut', category: 'developer', profileUrl: 'https://sr.ht/~{handle}/', detection: 'status' },
  { name: 'npm', category: 'developer', profileUrl: 'https://www.npmjs.com/~{handle}', detection: 'status' },
  { name: 'PyPI', category: 'developer', profileUrl: 'https://pypi.org/user/{handle}/', detection: 'status' },
  { name: 'Docker Hub', category: 'developer', profileUrl: 'https://hub.docker.com/u/{handle}', checkUrl: 'https://hub.docker.com/v2/users/{handle}/', detection: 'api', foundWhen: '"username"' },
  { name: 'Hugging Face', category: 'developer', profileUrl: 'https://huggingface.co/{handle}', checkUrl: 'https://huggingface.co/api/users/{handle}/overview', detection: 'api', foundWhen: '"user"' },
  { name: 'Kaggle', category: 'developer', profileUrl: 'https://www.kaggle.com/{handle}', detection: 'status' },
  { name: 'CodePen', category: 'developer', profileUrl: 'https://codepen.io/{handle}', detection: 'status' },
  { name: 'Hashnode', category: 'developer', profileUrl: 'https://{handle}.hashnode.dev/', detection: 'status', handlePattern: SUBDOMAIN_HANDLE },
  { name: 'Exercism', category: 'developer', profileUrl: 'https://exercism.org/profiles/{handle}', detection: 'status' },
  { name: 'Codewars', category: 'developer', profileUrl: 'https://www.codewars.com/users/{handle}', checkUrl: 'https://www.codewars.com/api/v1/users/{handle}', detection: 'api', foundWhen: '"username"' },
  { name: 'LeetCode', category: 'developer', profileUrl: 'https://leetcode.com/u/{handle}/', detection: 'string', notFoundWhen: 'Page Not Found' },
  { name: 'HackerRank', category: 'developer', profileUrl: 'https://www.hackerrank.com/profile/{handle}', detection: 'status' },
  { name: 'Codeforces', category: 'developer', profileUrl: 'https://codeforces.com/profile/{handle}', checkUrl: 'https://codeforces.com/api/user.info?handles={handle}', detection: 'api', foundWhen: '"status":"OK"', notFoundWhen: '"status":"FAILED"' },
  { name: 'TryHackMe', category: 'developer', profileUrl: 'https://tryhackme.com/p/{handle}', detection: 'status' },
  { name: 'Root-Me', category: 'developer', profileUrl: 'https://www.root-me.org/{handle}', detection: 'status' },
  { name: 'Observable', category: 'developer', profileUrl: 'https://observablehq.com/@{handle}', detection: 'status' },
  { name: 'Glitch', category: 'developer', profileUrl: 'https://glitch.com/@{handle}', detection: 'status' },
  { name: 'itch.io', category: 'developer', profileUrl: 'https://{handle}.itch.io/', detection: 'status', handlePattern: SUBDOMAIN_HANDLE },

  // ---- Social ----
  { name: 'Bluesky', category: 'social', profileUrl: 'https://bsky.app/profile/{handle}.bsky.social', checkUrl: 'https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile?actor={handle}.bsky.social', detection: 'api', foundWhen: '"did"' },
  { name: 'Mastodon.social', category: 'social', profileUrl: 'https://mastodon.social/@{handle}', checkUrl: 'https://mastodon.social/api/v1/accounts/lookup?acct={handle}', detection: 'api', foundWhen: '"acct"' },
  { name: 'Telegram', category: 'social', profileUrl: 'https://t.me/{handle}', detection: 'string', foundWhen: 'tgme_page_title', notFoundWhen: 'tgme_page_additional' },
  { name: 'Threads', category: 'social', profileUrl: 'https://www.threads.net/@{handle}', detection: 'string', notFoundWhen: 'Sorry, this page isn' },
  { name: 'Pinterest', category: 'social', profileUrl: 'https://www.pinterest.com/{handle}/', detection: 'status' },
  { name: 'Tumblr', category: 'social', profileUrl: 'https://{handle}.tumblr.com/', detection: 'status', handlePattern: SUBDOMAIN_HANDLE },
  { name: 'Keybase', category: 'social', profileUrl: 'https://keybase.io/{handle}', checkUrl: 'https://keybase.io/_/api/1.0/user/lookup.json?usernames={handle}', detection: 'api', foundWhen: '"them":[{' },
  { name: 'Gravatar', category: 'social', profileUrl: 'https://gravatar.com/{handle}', detection: 'status' },
  { name: 'Linktree', category: 'social', profileUrl: 'https://linktr.ee/{handle}', detection: 'status' },
  { name: 'About.me', category: 'social', profileUrl: 'https://about.me/{handle}', detection: 'status' },
  { name: 'Patreon', category: 'social', profileUrl: 'https://www.patreon.com/{handle}', detection: 'status' },
  { name: 'Ko-fi', category: 'social', profileUrl: 'https://ko-fi.com/{handle}', detection: 'status' },
  { name: 'Buy Me a Coffee', category: 'social', profileUrl: 'https://buymeacoffee.com/{handle}', detection: 'status' },

  // ---- Creator / media ----
  { name: 'YouTube', category: 'creator', profileUrl: 'https://www.youtube.com/@{handle}', detection: 'status' },
  { name: 'Twitch', category: 'creator', profileUrl: 'https://www.twitch.tv/{handle}', detection: 'string', notFoundWhen: 'content is unavailable' },
  { name: 'Vimeo', category: 'creator', profileUrl: 'https://vimeo.com/{handle}', detection: 'status' },
  { name: 'SoundCloud', category: 'creator', profileUrl: 'https://soundcloud.com/{handle}', detection: 'status' },
  { name: 'Bandcamp', category: 'creator', profileUrl: 'https://{handle}.bandcamp.com/', detection: 'status', handlePattern: SUBDOMAIN_HANDLE },
  { name: 'Mixcloud', category: 'creator', profileUrl: 'https://www.mixcloud.com/{handle}/', checkUrl: 'https://api.mixcloud.com/{handle}/', detection: 'api', foundWhen: '"username"' },
  { name: 'Spotify', category: 'creator', profileUrl: 'https://open.spotify.com/user/{handle}', detection: 'status' },
  { name: 'Last.fm', category: 'creator', profileUrl: 'https://www.last.fm/user/{handle}', detection: 'status' },
  { name: 'Flickr', category: 'creator', profileUrl: 'https://www.flickr.com/people/{handle}/', detection: 'status' },
  { name: '500px', category: 'creator', profileUrl: 'https://500px.com/p/{handle}', detection: 'status' },
  { name: 'Unsplash', category: 'creator', profileUrl: 'https://unsplash.com/@{handle}', detection: 'status' },
  { name: 'Behance', category: 'creator', profileUrl: 'https://www.behance.net/{handle}', detection: 'status' },
  { name: 'Dribbble', category: 'creator', profileUrl: 'https://dribbble.com/{handle}', detection: 'status' },
  { name: 'ArtStation', category: 'creator', profileUrl: 'https://www.artstation.com/{handle}', detection: 'status' },
  { name: 'DeviantArt', category: 'creator', profileUrl: 'https://www.deviantart.com/{handle}', detection: 'status' },
  { name: 'Medium', category: 'creator', profileUrl: 'https://medium.com/@{handle}', detection: 'status' },
  { name: 'Substack', category: 'creator', profileUrl: 'https://{handle}.substack.com/', detection: 'status', handlePattern: SUBDOMAIN_HANDLE },
  { name: 'Wattpad', category: 'creator', profileUrl: 'https://www.wattpad.com/user/{handle}', detection: 'status' },
  { name: 'Speaker Deck', category: 'creator', profileUrl: 'https://speakerdeck.com/{handle}', detection: 'status' },
  { name: 'Letterboxd', category: 'creator', profileUrl: 'https://letterboxd.com/{handle}/', detection: 'status' },
  { name: 'Goodreads', category: 'creator', profileUrl: 'https://www.goodreads.com/{handle}', detection: 'status' },

  // ---- Gaming ----
  { name: 'Steam', category: 'gaming', profileUrl: 'https://steamcommunity.com/id/{handle}', detection: 'string', notFoundWhen: 'The specified profile could not be found' },
  { name: 'Chess.com', category: 'gaming', profileUrl: 'https://www.chess.com/member/{handle}', checkUrl: 'https://api.chess.com/pub/player/{handle}', detection: 'api', foundWhen: '"username"' },
  { name: 'Lichess', category: 'gaming', profileUrl: 'https://lichess.org/@/{handle}', checkUrl: 'https://lichess.org/api/user/{handle}', detection: 'api', foundWhen: '"username"' },
  { name: 'MyAnimeList', category: 'gaming', profileUrl: 'https://myanimelist.net/profile/{handle}', detection: 'status' },
  { name: 'AniList', category: 'gaming', profileUrl: 'https://anilist.co/user/{handle}/', detection: 'status' },
  { name: 'Trakt', category: 'gaming', profileUrl: 'https://trakt.tv/users/{handle}', detection: 'status' },
  { name: 'Discogs', category: 'gaming', profileUrl: 'https://www.discogs.com/user/{handle}', detection: 'status' },
  { name: 'Speedrun.com', category: 'gaming', profileUrl: 'https://www.speedrun.com/users/{handle}', checkUrl: 'https://www.speedrun.com/api/v1/users/{handle}', detection: 'api', foundWhen: '"names"' },

  // ---- Professional / academic / community ----
  { name: 'Product Hunt', category: 'professional', profileUrl: 'https://www.producthunt.com/@{handle}', detection: 'status' },
  { name: 'Wellfound', category: 'professional', profileUrl: 'https://wellfound.com/u/{handle}', detection: 'status' },
  { name: 'Crunchbase', category: 'professional', profileUrl: 'https://www.crunchbase.com/person/{handle}', detection: 'string', notFoundWhen: 'Page Not Found' },
  { name: 'ORCID', category: 'academic', profileUrl: 'https://orcid.org/{handle}', detection: 'status', handlePattern: /^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/ },
  { name: 'Internet Archive', category: 'community', profileUrl: 'https://archive.org/details/@{handle}', detection: 'status' },
  { name: 'OpenStreetMap', category: 'community', profileUrl: 'https://www.openstreetmap.org/user/{handle}', detection: 'status' },
  { name: 'Wikipedia', category: 'community', profileUrl: 'https://en.wikipedia.org/wiki/User:{handle}', checkUrl: 'https://en.wikipedia.org/w/api.php?action=query&list=users&ususers={handle}&usprop=registration&format=json', detection: 'api', foundWhen: '"userid"', notFoundWhen: '"missing"' },
  { name: 'eBay', category: 'community', profileUrl: 'https://www.ebay.com/usr/{handle}', detection: 'string', notFoundWhen: 'User ID invalid' },
  { name: 'Etsy', category: 'community', profileUrl: 'https://www.etsy.com/shop/{handle}', detection: 'status' },
  { name: 'Gumroad', category: 'community', profileUrl: 'https://{handle}.gumroad.com/', detection: 'status', handlePattern: SUBDOMAIN_HANDLE },
];

/** Platforms already covered by rich API probes in pivoters.ts. */
export const RICH_PROBE_PLATFORMS = ['GitHub', 'Reddit', 'HackerNews', 'DevTo', 'GitLab'];
