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
  | 'community'
  | 'music'
  | 'art'
  | 'writing'
  | 'fitness'
  | 'crypto'
  | 'fediverse'
  | 'finance';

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
  /**
   * 'core' (default) sites run in every mode incl. FAST; 'extended' sites
   * run in AUTO/DEEP only, keeping FAST bounded as the dataset grows.
   */
  tier?: 'core' | 'extended';
  /** Final-URL substring that proves non-existence (soft-404 redirects). */
  notFoundUrlIncludes?: string;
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

  // ---- Extended tier (AUTO/DEEP only; sources round 2) ----
  // Every entry below was empirically probed with a nonsense handle
  // (2026-12-23): status entries returned a real 404/410, string/api
  // entries carry a not-found marker, and 403 bot-wall entries report
  // `unknown` rather than guessing. Sites that returned 200 for a
  // nonsense handle with no marker (CodeChef, Duolingo web, Misskey,
  // Guilded, Hevy, Mapillary, Notion sites, Odysee, BeatStars, eToro,
  // Game Jolt, GeeksforGeeks, InterviewBit, CodinGame, Topcoder,
  // Zooniverse web, Backloggd, F6S) were pruned or switched to their
  // public JSON API where one exists.

  // Developer / learning (extended)
  { name: 'SourceForge', category: 'developer', tier: 'extended', profileUrl: 'https://sourceforge.net/u/{handle}/', detection: 'status' },
  { name: 'Launchpad', category: 'developer', tier: 'extended', profileUrl: 'https://launchpad.net/~{handle}', detection: 'status' },
  { name: 'Gitea', category: 'developer', tier: 'extended', profileUrl: 'https://gitea.com/{handle}', detection: 'status' },
  { name: 'StackBlitz', category: 'developer', tier: 'extended', profileUrl: 'https://stackblitz.com/@{handle}', detection: 'status' },
  { name: 'JSFiddle', category: 'developer', tier: 'extended', profileUrl: 'https://jsfiddle.net/user/{handle}/', detection: 'status' },
  { name: 'AtCoder', category: 'developer', tier: 'extended', profileUrl: 'https://atcoder.jp/users/{handle}', detection: 'status' },
  { name: 'HackerEarth', category: 'developer', tier: 'extended', profileUrl: 'https://www.hackerearth.com/@{handle}', detection: 'status' },
  { name: 'crates.io', category: 'developer', tier: 'extended', profileUrl: 'https://crates.io/users/{handle}', checkUrl: 'https://crates.io/api/v1/users/{handle}', detection: 'api', foundWhen: '"user"' },
  { name: 'RubyGems', category: 'developer', tier: 'extended', profileUrl: 'https://rubygems.org/profiles/{handle}', checkUrl: 'https://rubygems.org/api/v1/profiles/{handle}.json', detection: 'api', foundWhen: '"handle"' },
  { name: 'NuGet', category: 'developer', tier: 'extended', profileUrl: 'https://www.nuget.org/profiles/{handle}', detection: 'status' },
  { name: 'Hex.pm', category: 'developer', tier: 'extended', profileUrl: 'https://hex.pm/users/{handle}', checkUrl: 'https://hex.pm/api/users/{handle}', detection: 'api', foundWhen: '"username"' },
  { name: 'MetaCPAN', category: 'developer', tier: 'extended', profileUrl: 'https://metacpan.org/author/{handle}', checkUrl: 'https://fastapi.metacpan.org/v1/author/{handle}', detection: 'api', foundWhen: '"pauseid"', handlePattern: /^[A-Z][A-Z0-9]{2,}$/ },
  { name: 'HackMD', category: 'developer', tier: 'extended', profileUrl: 'https://hackmd.io/@{handle}', detection: 'status' },
  { name: 'freeCodeCamp', category: 'developer', tier: 'extended', profileUrl: 'https://www.freecodecamp.org/{handle}', detection: 'status' },
  { name: 'WakaTime', category: 'developer', tier: 'extended', profileUrl: 'https://wakatime.com/@{handle}', detection: 'status' },
  { name: 'Codecademy', category: 'developer', tier: 'extended', profileUrl: 'https://www.codecademy.com/profiles/{handle}', detection: 'string', notFoundWhen: 'could not be found' },
  { name: 'Khan Academy', category: 'developer', tier: 'extended', profileUrl: 'https://www.khanacademy.org/profile/{handle}', detection: 'string', notFoundWhen: 'This page is unavailable' },
  { name: 'Duolingo', category: 'community', tier: 'extended', profileUrl: 'https://www.duolingo.com/profile/{handle}', checkUrl: 'https://www.duolingo.com/2017-06-30/users?username={handle}', detection: 'api', foundWhen: '"users":[{' },
  { name: 'Zooniverse', category: 'community', tier: 'extended', profileUrl: 'https://www.zooniverse.org/users/{handle}', checkUrl: 'https://panoptes.zooniverse.org/users?login={handle}', detection: 'api', foundWhen: '"users":[{' },

  // Fediverse / decentralized social (extended)
  { name: 'Mastodon.online', category: 'fediverse', tier: 'extended', profileUrl: 'https://mastodon.online/@{handle}', checkUrl: 'https://mastodon.online/api/v1/accounts/lookup?acct={handle}', detection: 'api', foundWhen: '"acct"' },
  { name: 'Fosstodon', category: 'fediverse', tier: 'extended', profileUrl: 'https://fosstodon.org/@{handle}', checkUrl: 'https://fosstodon.org/api/v1/accounts/lookup?acct={handle}', detection: 'api', foundWhen: '"acct"' },
  { name: 'Hachyderm', category: 'fediverse', tier: 'extended', profileUrl: 'https://hachyderm.io/@{handle}', checkUrl: 'https://hachyderm.io/api/v1/accounts/lookup?acct={handle}', detection: 'api', foundWhen: '"acct"' },
  { name: 'Infosec Exchange', category: 'fediverse', tier: 'extended', profileUrl: 'https://infosec.exchange/@{handle}', checkUrl: 'https://infosec.exchange/api/v1/accounts/lookup?acct={handle}', detection: 'api', foundWhen: '"acct"' },
  { name: 'mstdn.social', category: 'fediverse', tier: 'extended', profileUrl: 'https://mstdn.social/@{handle}', checkUrl: 'https://mstdn.social/api/v1/accounts/lookup?acct={handle}', detection: 'api', foundWhen: '"acct"' },
  { name: 'Pixelfed', category: 'fediverse', tier: 'extended', profileUrl: 'https://pixelfed.social/@{handle}', checkUrl: 'https://pixelfed.social/api/v1/accounts/lookup?acct={handle}', detection: 'api', foundWhen: '"acct"' },
  { name: 'Lemmy.world', category: 'fediverse', tier: 'extended', profileUrl: 'https://lemmy.world/u/{handle}', checkUrl: 'https://lemmy.world/api/v3/user?username={handle}', detection: 'api', foundWhen: '"person"' },
  { name: 'Micro.blog', category: 'fediverse', tier: 'extended', profileUrl: 'https://micro.blog/{handle}', detection: 'status' },
  { name: 'Write.as', category: 'writing', tier: 'extended', profileUrl: 'https://write.as/{handle}', detection: 'status' },
  { name: 'Bear Blog', category: 'writing', tier: 'extended', profileUrl: 'https://{handle}.bearblog.dev/', detection: 'status', handlePattern: SUBDOMAIN_HANDLE },
  { name: 'WordPress.com', category: 'writing', tier: 'extended', profileUrl: 'https://{handle}.wordpress.com/', detection: 'status', handlePattern: SUBDOMAIN_HANDLE },
  { name: 'Blogspot', category: 'writing', tier: 'extended', profileUrl: 'https://{handle}.blogspot.com/', detection: 'status', handlePattern: SUBDOMAIN_HANDLE },
  { name: 'Ghost.io', category: 'writing', tier: 'extended', profileUrl: 'https://{handle}.ghost.io/', detection: 'status', handlePattern: SUBDOMAIN_HANDLE },
  { name: 'GitBook', category: 'developer', tier: 'extended', profileUrl: 'https://{handle}.gitbook.io/', detection: 'status', handlePattern: SUBDOMAIN_HANDLE },
  { name: 'Neocities', category: 'creator', tier: 'extended', profileUrl: 'https://{handle}.neocities.org/', detection: 'status', handlePattern: SUBDOMAIN_HANDLE },
  { name: 'Carrd', category: 'creator', tier: 'extended', profileUrl: 'https://{handle}.carrd.co/', detection: 'status', handlePattern: SUBDOMAIN_HANDLE },
  { name: 'Wixsite', category: 'creator', tier: 'extended', profileUrl: 'https://{handle}.wixsite.com/', detection: 'status', handlePattern: SUBDOMAIN_HANDLE },
  { name: 'AllMyLinks', category: 'social', tier: 'extended', profileUrl: 'https://allmylinks.com/{handle}', detection: 'status' },
  { name: 'Beacons', category: 'social', tier: 'extended', profileUrl: 'https://beacons.ai/{handle}', detection: 'string', notFoundWhen: 'Page Not Found' },
  { name: 'Snapchat', category: 'social', tier: 'extended', profileUrl: 'https://www.snapchat.com/add/{handle}', detection: 'status' },
  { name: 'Tellonym', category: 'social', tier: 'extended', profileUrl: 'https://tellonym.me/{handle}', detection: 'status' },
  { name: 'Disqus', category: 'community', tier: 'extended', profileUrl: 'https://disqus.com/by/{handle}', detection: 'status' },
  { name: 'Quora', category: 'community', tier: 'extended', profileUrl: 'https://www.quora.com/profile/{handle}', detection: 'string', notFoundWhen: 'Page Not Found' },
  { name: 'Minds', category: 'social', tier: 'extended', profileUrl: 'https://www.minds.com/{handle}', detection: 'status' },
  { name: 'Rumble', category: 'creator', tier: 'extended', profileUrl: 'https://rumble.com/user/{handle}', detection: 'string', notFoundWhen: 'Page Not Found' },
  { name: 'Kick', category: 'creator', tier: 'extended', profileUrl: 'https://kick.com/{handle}', checkUrl: 'https://kick.com/api/v2/channels/{handle}', detection: 'api', foundWhen: '"slug"' },
  { name: 'Couchsurfing', category: 'community', tier: 'extended', profileUrl: 'https://www.couchsurfing.com/people/{handle}', detection: 'status' },
  { name: 'Foursquare', category: 'community', tier: 'extended', profileUrl: 'https://foursquare.com/{handle}', detection: 'status' },
  { name: 'TripAdvisor', category: 'community', tier: 'extended', profileUrl: 'https://www.tripadvisor.com/Profile/{handle}', detection: 'string', notFoundWhen: 'Page Not Found' },

  // Music (extended)
  { name: 'Audiomack', category: 'music', tier: 'extended', profileUrl: 'https://audiomack.com/{handle}', detection: 'string', notFoundWhen: 'Page Not Found' },
  { name: 'Audius', category: 'music', tier: 'extended', profileUrl: 'https://audius.co/{handle}', checkUrl: 'https://discoveryprovider.audius.co/v1/users/handle/{handle}', detection: 'api', foundWhen: '"data"' },
  { name: 'ReverbNation', category: 'music', tier: 'extended', profileUrl: 'https://www.reverbnation.com/{handle}', detection: 'status' },
  { name: 'Splice', category: 'music', tier: 'extended', profileUrl: 'https://splice.com/{handle}', detection: 'status' },
  { name: 'ccMixter', category: 'music', tier: 'extended', profileUrl: 'https://ccmixter.org/people/{handle}', detection: 'status' },
  { name: 'Jamendo', category: 'music', tier: 'extended', profileUrl: 'https://www.jamendo.com/artist/{handle}', detection: 'status' },
  { name: 'Songkick', category: 'music', tier: 'extended', profileUrl: 'https://www.songkick.com/users/{handle}', detection: 'string', notFoundWhen: 'Page Not Found' },
  { name: 'Rate Your Music', category: 'music', tier: 'extended', profileUrl: 'https://rateyourmusic.com/~{handle}', detection: 'string', notFoundWhen: 'Page Not Found' },

  // Art / design / making (extended)
  { name: 'Sketchfab', category: 'art', tier: 'extended', profileUrl: 'https://sketchfab.com/{handle}', detection: 'status' },
  { name: 'Society6', category: 'art', tier: 'extended', profileUrl: 'https://society6.com/{handle}', detection: 'status' },
  { name: 'Redbubble', category: 'art', tier: 'extended', profileUrl: 'https://www.redbubble.com/people/{handle}', detection: 'string', notFoundWhen: 'Page Not Found' },
  { name: 'Saatchi Art', category: 'art', tier: 'extended', profileUrl: 'https://www.saatchiart.com/{handle}', detection: 'string', notFoundWhen: 'Page Not Found' },
  { name: 'Cara', category: 'art', tier: 'extended', profileUrl: 'https://cara.app/{handle}', detection: 'string', notFoundWhen: 'Page Not Found' },
  { name: 'Printables', category: 'art', tier: 'extended', profileUrl: 'https://www.printables.com/@{handle}', detection: 'string', notFoundWhen: 'Page Not Found' },
  { name: 'Newgrounds', category: 'art', tier: 'extended', profileUrl: 'https://{handle}.newgrounds.com/', detection: 'string', notFoundWhen: 'Page Not Found', handlePattern: SUBDOMAIN_HANDLE },

  // Writing / books (extended)
  { name: 'Vocal', category: 'writing', tier: 'extended', profileUrl: 'https://vocal.media/authors/{handle}', detection: 'status' },
  { name: 'Open Library', category: 'writing', tier: 'extended', profileUrl: 'https://openlibrary.org/people/{handle}', detection: 'status' },
  { name: 'StoryGraph', category: 'writing', tier: 'extended', profileUrl: 'https://app.thestorygraph.com/profile/{handle}', detection: 'string', notFoundWhen: "doesn't exist" },
  { name: 'LibraryThing', category: 'writing', tier: 'extended', profileUrl: 'https://www.librarything.com/profile/{handle}', detection: 'string', notFoundWhen: 'Page Not Found' },

  // Fitness / outdoors (extended)
  { name: 'Komoot', category: 'fitness', tier: 'extended', profileUrl: 'https://www.komoot.com/user/{handle}', detection: 'status' },
  { name: 'AllTrails', category: 'fitness', tier: 'extended', profileUrl: 'https://www.alltrails.com/members/{handle}', detection: 'string', notFoundWhen: 'Page Not Found' },
  { name: 'Geocaching', category: 'fitness', tier: 'extended', profileUrl: 'https://www.geocaching.com/p/?u={handle}', detection: 'status' },

  // Crypto / web3 / finance (extended)
  { name: 'Farcaster', category: 'crypto', tier: 'extended', profileUrl: 'https://farcaster.xyz/{handle}', checkUrl: 'https://api.warpcast.com/v2/user-by-username?username={handle}', detection: 'api', foundWhen: '"fid"' },
  { name: 'Hey.xyz', category: 'crypto', tier: 'extended', profileUrl: 'https://hey.xyz/u/{handle}', detection: 'status' },
  { name: 'OpenSea', category: 'crypto', tier: 'extended', profileUrl: 'https://opensea.io/{handle}', detection: 'status' },
  { name: 'Rarible', category: 'crypto', tier: 'extended', profileUrl: 'https://rarible.com/{handle}', detection: 'string', notFoundWhen: 'Page Not Found', notFoundUrlIncludes: '/404' },
  { name: 'Foundation', category: 'crypto', tier: 'extended', profileUrl: 'https://foundation.app/@{handle}', detection: 'status' },
  { name: 'SuperRare', category: 'crypto', tier: 'extended', profileUrl: 'https://superrare.com/{handle}', detection: 'status' },
  { name: 'Zora', category: 'crypto', tier: 'extended', profileUrl: 'https://zora.co/@{handle}', detection: 'status' },
  { name: 'Steemit', category: 'crypto', tier: 'extended', profileUrl: 'https://steemit.com/@{handle}', detection: 'status' },
  { name: 'TradingView', category: 'finance', tier: 'extended', profileUrl: 'https://www.tradingview.com/u/{handle}', detection: 'status' },
  { name: 'StockTwits', category: 'finance', tier: 'extended', profileUrl: 'https://stocktwits.com/{handle}', detection: 'status' },
  { name: 'Seeking Alpha', category: 'finance', tier: 'extended', profileUrl: 'https://seekingalpha.com/author/{handle}', detection: 'status' },

  // Academic / professional (extended)
  { name: 'Zotero', category: 'academic', tier: 'extended', profileUrl: 'https://www.zotero.org/{handle}', detection: 'status' },
  { name: 'Hypothes.is', category: 'academic', tier: 'extended', profileUrl: 'https://hypothes.is/users/{handle}', detection: 'status' },
  { name: 'ResearchGate', category: 'academic', tier: 'extended', profileUrl: 'https://www.researchgate.net/profile/{handle}', detection: 'string', notFoundWhen: 'Page Not Found' },
  { name: 'Academia.edu', category: 'academic', tier: 'extended', profileUrl: 'https://{handle}.academia.edu/', detection: 'string', notFoundWhen: 'Page Not Found', handlePattern: SUBDOMAIN_HANDLE },

  // Gaming (extended)
  { name: 'Roblox', category: 'gaming', tier: 'extended', profileUrl: 'https://www.roblox.com/users/profile?username={handle}', detection: 'status' },
  { name: 'FACEIT', category: 'gaming', tier: 'extended', profileUrl: 'https://www.faceit.com/en/players/{handle}', detection: 'string', notFoundWhen: 'Page Not Found' },
  { name: 'PSNProfiles', category: 'gaming', tier: 'extended', profileUrl: 'https://psnprofiles.com/{handle}', detection: 'string', notFoundWhen: 'Page Not Found' },
  { name: 'Planet Minecraft', category: 'gaming', tier: 'extended', profileUrl: 'https://www.planetminecraft.com/member/{handle}', detection: 'string', notFoundWhen: 'Page Not Found' },
  { name: 'NameMC', category: 'gaming', tier: 'extended', profileUrl: 'https://namemc.com/profile/{handle}', detection: 'string', notFoundWhen: 'Page Not Found' },
  { name: 'BoardGameGeek', category: 'gaming', tier: 'extended', profileUrl: 'https://boardgamegeek.com/user/{handle}', detection: 'string', notFoundWhen: 'Page Not Found' },
  { name: 'ChessTempo', category: 'gaming', tier: 'extended', profileUrl: 'https://chesstempo.com/gamedb/player/{handle}', detection: 'string', notFoundWhen: 'Page Not Found' },
  { name: 'D&D Beyond', category: 'gaming', tier: 'extended', profileUrl: 'https://www.dndbeyond.com/members/{handle}', detection: 'status' },

  // Marketplace (extended)
  { name: 'Depop', category: 'community', tier: 'extended', profileUrl: 'https://www.depop.com/{handle}', detection: 'string', notFoundWhen: 'Page Not Found' },
  { name: 'Poshmark', category: 'community', tier: 'extended', profileUrl: 'https://poshmark.com/closet/{handle}', detection: 'status' },
  { name: 'Grailed', category: 'community', tier: 'extended', profileUrl: 'https://www.grailed.com/{handle}', detection: 'string', notFoundWhen: 'Page Not Found' },
  { name: 'Big Cartel', category: 'community', tier: 'extended', profileUrl: 'https://{handle}.bigcartel.com/', detection: 'status', handlePattern: SUBDOMAIN_HANDLE },
  { name: 'Storenvy', category: 'community', tier: 'extended', profileUrl: 'https://{handle}.storenvy.com/', detection: 'status', handlePattern: SUBDOMAIN_HANDLE },
];

export const CORE_USERNAME_SITES = USERNAME_SITES.filter((s) => s.tier !== 'extended');
export const EXTENDED_USERNAME_SITES = USERNAME_SITES.filter((s) => s.tier === 'extended');

/** Platforms already covered by rich API probes in pivoters.ts. */
export const RICH_PROBE_PLATFORMS = ['GitHub', 'Reddit', 'HackerNews', 'DevTo', 'GitLab'];
