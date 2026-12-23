# Person Trace

**Person Trace** is an open-source intelligence (OSINT) and public-footprint research workstation built with React 19, TypeScript, Vite, Tailwind CSS v4, and Express 4.

## Disclaimer

Person Trace is intended for **open-source research and educational use only**. It is **not** a consumer reporting agency or an FCRA-compliant tool, and must **not** be used for employment, tenant screening, credit, insurance, or eligibility decisions.

## Core Architecture

- **Seed Research Form**: Full Name, Alias/Username, Email, Domain, and optional Profile Photo upload with client-side 64-bit `dHash` calculation.
- **Search & Grounding Pipeline**: Express 4 backend orchestrating SearXNG, SerpApi / Serper / Google Lens reverse-image hooks, and `gemini-3.5-flash-lite` with Google Search grounding.
- **Coverage Sweep**: bundled 170-site username-presence dataset (`server/search/usernameSites.ts`, fixed public hosts only, no login), tiered core (FAST) + extended (AUTO/DEEP) across developer, social, fediverse, creator, music, art, writing, gaming, fitness, crypto, finance, academic, and community sites. Detection is API marker > HTML marker > real-404 status; every extended entry was probed with a nonsense handle and sites that answer 200 for missing profiles were pruned or switched to their public JSON API. Name-only seeds derive a probable handle and sweep it; derived hits only become identity evidence when the profile itself names the person. Blocked/rate-limited sites report `unknown`, never a guess.
- **Extended Sources** (`server/search/extendedSources.ts`, AUTO/DEEP): keyless fixed-host public APIs — Crossref, arXiv, Europe PMC, PubMed, OpenAlex works, Semantic Scholar papers, ORCID expanded search + employments, PatentsView (USPTO inventors), SEC EDGAR full-text filings, USAspending recipients, MusicBrainz, Open Library authors, Internet Archive texts/audio/movies, GDELT news mentions, Federal Register, CourtListener published opinions (labeled as mentions), ENS name resolution, and sports/games enrichment (Chess.com ratings, Lichess, Steam member-since, LeetCode, HackerRank). Records only become timeline events when the author/inventor name actually matches the seed; dates keep source precision. Key-gated or bot-walled platforms (Google Scholar, Crunchbase, Spotify artist, Goodreads author, Strava, Discogs, DBLP, OpenCorporates, Google Patents, Congress.gov, archive.today) are covered by combined `site:` search queries, never direct scraping. No people-search brokers, addresses, phones, relatives, or breach data — ever.
- **Two-Tier Caching**: In-memory / IndexedDB 64-bit `dHash` Hamming-distance lookup paired with persistent disk cache JSON (`data/seed-cache.json` + `data/runtime-cache.json`).
- **Photo Appearance Analysis**: with a Gemini key, the seed photo yields visible-trait estimates (eye/hair color, facial hair, glasses, distinguishing features, broad age band, build, skin tone, presentation), each with capped confidence and "AI-estimated, may be wrong" labeling, cross-checked against Wikidata height/birth/eye/hair facts as weak signals. Ethnicity/heritage and gender identity are never inferred; height/weight are broad ranges only for full-body photos with reference objects, otherwise explicitly not estimable.
- **Dossier Export Engine**: Export structured subject dossiers as **PDF** (`jsPDF`) or **ZIP** (`JSZip` containing `dossier.md`, `dossier.json`, `dossier.pdf`, and uploaded photo when present).

## Local Development

```bash
npm install
npm run dev
```

Default local dev port is **`3001`** (`http://localhost:3001`), configurable via `PORT` in `.env`.

## Environment Variables

Copy `.env.example` to `.env` and populate any keys you wish to enable:

- `PORT` — server port (defaults to `3001`)
- `GEMINI_API_KEY` — enables `gemini-3.5-flash-lite` Google Search grounding and synthesis
- `SEARXNG_URL` — your SearXNG instance URL (no default; person-search queries go to this instance, so use one you trust — ideally your own). Set `SEARXNG_ALLOW_PRIVATE=true` only if users may point the app at private/local instances.
- `SERPAPI_KEY` / `SERPER_API_KEY` — optional Google Lens / web search providers
- `SEC_EDGAR_USER_AGENT` — optional declared User-Agent with contact info for SEC EDGAR full-text search (SEC fair-access policy; without it EDGAR may refuse and that source simply returns nothing)
- `ADMIN_PASSCODE` / `DEV_PASSCODE` — optional server-side passcodes for the protected admin dossier route

## Confidence calibration eval

Candidate confidence is tuned against a labeled, fully synthetic eval set
(no network, no API keys):

```bash
bun run eval:confidence            # report: threshold metrics + calibration
bun run eval:confidence -- --check # regression gates (also run in CI)
```

See `eval/confidence/README.md` for what it measures, how to add cases, and
its limitations. Confidence is an estimate, not a verified probability —
the UI shows it as a Low/Moderate/High band with the estimate, and the
underlying signals are always listed on the candidate.
