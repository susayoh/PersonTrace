import { GoogleGenAI, Type } from '@google/genai';
import { extractDomain } from '../../src/utils/searchHelpers';

export type SearchCategory =
  | 'auto'
  | 'general'
  | 'anime'
  | 'movies_tv'
  | 'gaming'
  | 'music'
  | 'social'
  | 'unfiltered';

export type ResolvedSearchCategory = Exclude<SearchCategory, 'auto'>;

export interface SearchProfile {
  category: ResolvedSearchCategory;
  label: string;
  safesearchOff: boolean;
  hideEncyclopedia: boolean;
  searchBothCategories: boolean;
  querySuffixHint?: string;
  boostedDomains: string[];
  penalizedDomains: string[];
}

export interface DetectedIntentResult {
  category: ResolvedSearchCategory;
  resolvedCategory: ResolvedSearchCategory;
  reason: string;
  intentReason: string;
  profile: SearchProfile;
  confidence: 'high' | 'medium' | 'low';
  source: 'explicit' | 'heuristic' | 'gemini' | 'fallback';
  matchedKeywords: string[];
}

export type CustomBoostDomainsMap = Partial<Record<ResolvedSearchCategory | 'all', string[] | string>>;

export const DEFAULT_PENALIZED_MERCH_DOMAINS: string[] = [
  'amazon.com',
  'ebay.com',
  'etsy.com',
  'pinterest.com',
  'walmart.com',
  'aliexpress.com',
  'temu.com',
  'redbubble.com',
  'teepublic.com',
  'mercari.com',
  'poshmark.com',
  'wish.com',
];

export const UNFILTERED_PENALIZED_SPORTS_AND_NEWS_DOMAINS: string[] = [
  'espn.com',
  'nfl.com',
  'nba.com',
  'utsports.com',
  'ncaa.com',
  'cbssports.com',
  'britannica.com',
  '247sports.com',
  'maxpreps.com',
  'hudl.com',
  'bleacherreport.com',
  'foxsports.com',
  'nbcsports.com',
  'si.com',
];

export const SEARCH_PROFILES: Record<ResolvedSearchCategory, SearchProfile> = {
  general: {
    category: 'general',
    label: 'General',
    safesearchOff: false,
    hideEncyclopedia: true,
    searchBothCategories: false,
    querySuffixHint: undefined,
    boostedDomains: [
      'youtube.com',
      'youtu.be',
      'vimeo.com',
      'reddit.com',
      'archive.org',
      'tiktok.com',
    ],
    penalizedDomains: DEFAULT_PENALIZED_MERCH_DOMAINS,
  },
  anime: {
    category: 'anime',
    label: 'Anime',
    safesearchOff: false,
    hideEncyclopedia: false,
    searchBothCategories: false,
    querySuffixHint: 'anime clip',
    boostedDomains: [
      'myanimelist.net',
      'anilist.co',
      'crunchyroll.com',
      'sakugabooru.com',
      'youtube.com',
      'youtu.be',
      'bilibili.com',
      'anidb.net',
      'livechart.me',
      'reddit.com',
      'tiktok.com',
    ],
    penalizedDomains: DEFAULT_PENALIZED_MERCH_DOMAINS,
  },
  movies_tv: {
    category: 'movies_tv',
    label: 'Movies/TV',
    safesearchOff: false,
    hideEncyclopedia: false,
    searchBothCategories: false,
    querySuffixHint: 'scene clip',
    boostedDomains: [
      'youtube.com',
      'youtu.be',
      'vimeo.com',
      'letterboxd.com',
      'rottentomatoes.com',
      'archive.org',
      'reddit.com',
      'tiktok.com',
    ],
    penalizedDomains: DEFAULT_PENALIZED_MERCH_DOMAINS,
  },
  gaming: {
    category: 'gaming',
    label: 'Gaming',
    safesearchOff: false,
    hideEncyclopedia: false,
    searchBothCategories: false,
    querySuffixHint: 'gameplay clip',
    boostedDomains: [
      'twitch.tv',
      'youtube.com',
      'youtu.be',
      'kick.com',
      'reddit.com',
      'ign.com',
      'gamespot.com',
      'steampowered.com',
      'tiktok.com',
    ],
    penalizedDomains: DEFAULT_PENALIZED_MERCH_DOMAINS,
  },
  music: {
    category: 'music',
    label: 'Music',
    safesearchOff: false,
    hideEncyclopedia: true,
    searchBothCategories: false,
    querySuffixHint: 'music video',
    boostedDomains: [
      'youtube.com',
      'youtu.be',
      'vimeo.com',
      'soundcloud.com',
      'genius.com',
      'bandcamp.com',
      'spotify.com',
      'tiktok.com',
    ],
    penalizedDomains: DEFAULT_PENALIZED_MERCH_DOMAINS,
  },
  social: {
    category: 'social',
    label: 'Social',
    safesearchOff: false,
    hideEncyclopedia: true,
    searchBothCategories: false,
    querySuffixHint: 'viral clip',
    boostedDomains: [
      'tiktok.com',
      'instagram.com',
      'x.com',
      'twitter.com',
      'reddit.com',
      'redd.it',
      'youtube.com',
      'youtu.be',
      'twitch.tv',
      'threads.net',
    ],
    penalizedDomains: DEFAULT_PENALIZED_MERCH_DOMAINS,
  },
  unfiltered: {
    category: 'unfiltered',
    label: 'Unfiltered (18+)',
    safesearchOff: true,
    hideEncyclopedia: true,
    searchBothCategories: true,
    querySuffixHint: undefined,
    boostedDomains: [
      'hanime.tv',
      'hdhentai.tv',
      'saradahentai.com',
      'hentaiporn.tube',
      'hentaihaven.xxx',
      'muchohentai.com',
      'rule34video.com',
      'redgifs.com',
      'pornhub.com',
      'xvideos.com',
      'xhamster.com',
      'spankbang.com',
      'eporner.com',
      'xnxx.com',
      'redtube.com',
      'youporn.com',
      'tube8.com',
      'beeg.com',
      'tnaflix.com',
      'motherless.com',
      'hqporner.com',
      'sxyprn.com',
      'daftsex.com',
      'iafd.com',
      'freeones.com',
      'boobpedia.com',
      'babepedia.com',
      'indexxx.com',
      'thenude.com',
      'data18.com',
      'brazzers.com',
      'vixen.com',
      'blacked.com',
      'tushy.com',
      'deeper.com',
      'adulttime.com',
      'naughtyamerica.com',
      'realitykings.com',
      'teamskeet.com',
      'bangbros.com',
      'mofos.com',
      'evilangel.com',
      'kink.com',
      'onlyfans.com',
      'fansly.com',
      'manyvids.com',
      'chaturbate.com',
      'stripchat.com',
      'javhd.com',
      'javlibrary.com',
      'javdb.com',
      'r18.com',
      'dmm.co.jp',
    ],
    penalizedDomains: [
      ...DEFAULT_PENALIZED_MERCH_DOMAINS,
      ...UNFILTERED_PENALIZED_SPORTS_AND_NEWS_DOMAINS,
    ],
  },
};

export function getTargetPlatformsSummaryForCategory(
  category?: SearchCategory | ResolvedSearchCategory | string | null
): string {
  const clean = String(category || 'general').trim().toLowerCase();
  switch (clean) {
    case 'unfiltered':
      return 'Adult Video Sites & Performer Databases (Pornhub, XVideos, xHamster, SpankBang, IAFD, FreeOnes, Boobpedia)';
    case 'anime':
      return 'Crunchyroll, MyAnimeList, AniList, Sakugabooru, YouTube, Bilibili, Reddit';
    case 'movies_tv':
      return 'YouTube, Vimeo, Letterboxd, Rotten Tomatoes, Internet Archive, Reddit';
    case 'gaming':
      return 'Twitch, YouTube Gaming, Kick, IGN, GameSpot, Steam, Reddit';
    case 'music':
      return 'YouTube, Vimeo, SoundCloud, Genius, Bandcamp, Spotify, TikTok';
    case 'social':
      return 'TikTok, Instagram Reels, X / Twitter, Reddit, YouTube Shorts, Twitch';
    default:
      return 'YouTube, Vimeo, Reddit, Internet Archive, TikTok, Web';
  }
}

export function isValidSearchCategory(value: unknown): value is SearchCategory {
  return (
    value === 'auto' ||
    value === 'general' ||
    value === 'anime' ||
    value === 'movies_tv' ||
    value === 'gaming' ||
    value === 'music' ||
    value === 'social' ||
    value === 'unfiltered'
  );
}

export function getSearchProfile(category?: SearchCategory | string | null): SearchProfile {
  const clean = String(category || 'general').trim().toLowerCase();
  if (
    clean === 'anime' ||
    clean === 'movies_tv' ||
    clean === 'gaming' ||
    clean === 'music' ||
    clean === 'social' ||
    clean === 'unfiltered' ||
    clean === 'general'
  ) {
    return SEARCH_PROFILES[clean];
  }
  return SEARCH_PROFILES.general;
}

const EXPLICIT_ADULT_VIDEO_QUERY_RE =
  /(?:\b(?:hentai|hanime|hdhentai|saradahentai|hentaiporn|hentaihaven|muchohentai|ecchi|rule34|rule\s*34|r34|nsfw|porn|porno|pornstar|xxx|uncensored|doujin|doujinshi|jav|av\s+idol|eroge|ahegao|lewd|erotic|nude|nudity|sex\s+scene|sex\s+video|adult\s+video|adult\s+anime|pornhub|xvideos|xhamster|spankbang|eporner|redgifs|xnxx|redtube|youporn|onlyfans|fansly|brazzers|chaturbate)\b|(?:^|\s)18\+(?=\s|$))/i;

/**
 * Shared helper matching explicit adult/NSFW video queries (hentai, hanime, ecchi,
 * rule34, nsfw, porn, xxx, uncensored, doujin, jav, 18+, etc.).
 */
export function isExplicitAdultVideoQuery(query: string): boolean {
  const clean = String(query || '').trim();
  if (!clean) return false;
  if (EXPLICIT_ADULT_VIDEO_QUERY_RE.test(clean)) {
    return true;
  }
  return UNFILTERED_HEURISTIC_PATTERNS.some((re) => re.test(clean));
}

const UNFILTERED_HEURISTIC_PATTERNS: RegExp[] = [
  /\b(18\+|nsfw|xxx|porn|porno|pornstar|porn\s+star|porn\s+actress|porn\s+video|porn\s+scene|porn\s+clip|adult\s+actress|adult\s+actor|adult\s+performer|adult\s+star|adult\s+model|adult\s+film|adult\s+video|adult\s+movie|adult\s+scene|adult\s+clip|adult\s+site|adult\s+creator|adult\s+entertainer)\b/i,
  /\b(av\s+actress|av\s+idol|jav\s+actress|jav\s+idol|jav\s+model|jav\s+code|jav|gravure\s+idol|cam\s*girl|cam\s*model|onlyfans|fansly|manyvids|chaturbate|stripchat|brazzers|vixen|blacked|tushy|deeper|slayed|milfy|team\s*skeet|reality\s*kings|bang\s*bros|mofos|naughty\s*america|digital\s*playground|twistys|metart|playboy|penthouse|hustler|evil\s*angel|dorcel|girlsway|adult\s*time|kink\.com)\b/i,
  /\b(pornhub|xvideos|xhamster|spankbang|eporner|xnxx|redtube|youporn|tube8|beeg|tnaflix|motherless|hqporner|sxyprn|iafd|freeones|boobpedia|babepedia|indexxx|thenude|data18|hentai|hanime|hdhentai|saradahentai|hentaiporn|ecchi|doujin|doujinshi|rule34|redgifs|uncensored|erotic|nude\s+scene|sex\s+scene|leaked\s+onlyfans)\b/i,
  /\b(riley\s+reid|mia\s+khalifa|lana\s+rhoades|abella\s+danger|angela\s+white|eva\s+elfie|belle\s+delphine|adriana\s+chechik|sasha\s+grey|jenna\s+jameson|lisa\s+ann|mia\s+malkova|emily\s+willis|gabbie\s+carter|autumn\s+falls|violet\s+myers|elsa\s+jean|valentina\s+nappi|brandi\s+love|cory\s+chase|kendra\s+lust|alexis\s+texas|dani\s+daniels|gianna\s+michaels|asa\s+akira|hitomi\s+tanaka|yua\s+mikami|eimi\s+fukada|rae\s+lil\s+black|sweetie\s+fox|lena\s+paul|melody\s+marks|kira\s+noir|maitland\s+ward|savanna\s+sixx|skylar\s+vox|blake\s+blossom|jia\s+lissa|leah\s+gotti|dillion\s+harper|remy\s+lacroix|tori\s+black|nicole\s+aniston|kelsi\s+monroe|mandy\s+muse|johnny\s+sins)\b/i,
  /\b(ssis|ipx|stars|midv|fsdss|abp|abw|sone|jur|jul|roe|pred|mide|miad|ebod|pppd|snis|adn|rbd|ssni|ipz|apns|mird|wanZ|meyd)-\d{3,4}\b/i,
];

const ANIME_HEURISTIC_PATTERNS: RegExp[] = [
  /\b(anime|manga|ova|ona|amv|sakuga|sakugabooru|crunchyroll|myanimelist|anilist|anidb|shonen|shounen|shojo|shoujo|seinen|isekai|mecha|mahou\s+shoujo|vtuber|hololive|nijisanji|donghua|manhwa|webtoon|waifu|husbando)\b/i,
  /\b(studio\s+ghibli|mappa|ufotable|kyoani|kyoto\s+animation|toei\s+animation|studio\s+bones|wit\s+studio|studio\s+trigger|madhouse|cloverworks|a-1\s+pictures|studio\s+pierrot|production\s+i\.?g|sunrise|gainax|shaft)\b/i,
  /\b(jujutsu\s+kaisen|jjk|demon\s+slayer|kimetsu\s+no\s+yaiba|one\s+piece|naruto|shippuden|bleach|thousand\s+year\s+blood\s+war|attack\s+on\s+titan|shingeki\s+no\s+kyojin|chainsaw\s+man|frieren|solo\s+leveling|dragon\s+ball|goku|vegeta|gojo|sukuna|luffy|zoro|tanjiro|nezuko|eren\s+yeager|levi\s+ackerman|evangelion|cowboy\s+bebop|cyberpunk\s+edgerunners|jojo'?s\s+bizarre|bocchi\s+the\s+rock|oshi\s+no\s+ko|dandadan|blue\s+lock|my\s+hero\s+academia|boku\s+no\s+hero|hunter\s+x\s+hunter|fullmetal\s+alchemist|death\s+note|code\s+geass|steins;?gate|fate\/stay|fate\s+zero|gundam|sailor\s+moon|Yu-Gi-Oh|pokemon|spy\s+x\s+family|vinland\s+saga|berserk|mob\s+psycho|one\s+punch\s+man|haikyuu|fairy\s+tail|black\s+clover|re:zero|konosuBa|overlord|sword\s+art\s+online)\b/i,
  /\b(anime\s+opening|anime\s+ending|anime\s+fight|anime\s+scene|anime\s+episode|subbed\s+episode|dubbed\s+episode)\b/i,
];

const GAMING_HEURISTIC_PATTERNS: RegExp[] = [
  /\b(gameplay|walkthrough|playthrough|let'?s\s+play|speedrun|boss\s+fight|boss\s+battle|cutscene|game\s+clip|gaming|twitch\s+clip|twitch\s+stream|kick\s+stream|esports|fragmovie|killstreak|pvp|mmorpg|roguelike|soulslike|speedrunner|no\s+damage\s+run|hitless\s+run)\b/i,
  /\b(playstation|ps5|ps4|xbox|nintendo\s+switch|steam\s+deck|unreal\s+engine\s+5|rtx\s+4090|game\s+trailer|state\s+of\s+play|nintendo\s+direct|the\s+game\s+awards)\b/i,
  /\b(elden\s+ring|dark\s+souls|sekiro|bloodborne|armored\s+core|baldur'?s\s+gate|cyberpunk\s+2077|gta\s+v|gta\s+6|gta\s+vi|grand\s+theft\s+auto|red\s+dead\s+redemption|minecraft|fortnite|valorant|league\s+of\s+legends|counter-strike|cs2|csgo|overwatch|apex\s+legends|call\s+of\s+duty|warzone|zelda|tears\s+of\s+the\s+kingdom|breath\s+of\s+the\s+wild|super\s+mario|final\s+fantasy|resident\s+evil|silent\s+hill|halo|destiny\s+2|world\s+of\s+warcraft|genshin\s+impact|honkai\s+star\s+rail|wuthering\s+waves|zenless\s+zone\s+zero|roblox|helldivers|monster\s+hunter|street\s+fighter|tekken|smash\s+bros|god\s+of\s+war|ghost\s+of\s+tsushima|black\s+myth\s+wukong|hollow\s+knight|silksong|hades|stardew\s+valley|terraria|fallout|skyrim|witcher\s+3|mass\s+effect|metal\s+gear\s+solid|death\s+stranding|devil\s+may\s+cry|persona\s+5|metaphor\s+refantazio)\b/i,
];

const MUSIC_HEURISTIC_PATTERNS: RegExp[] = [
  /\b(music\s+video|official\s+video|official\s+mv|lyric\s+video|official\s+audio|lyrics|live\s+performance|concert\s+clip|acoustic\s+version|unplugged|dj\s+set|boiler\s+room|tiny\s+desk|vevo|mtv\s+live|album\s+track|title\s+track|guitar\s+solo|drum\s+cover|bass\s+cover|piano\s+cover|vocal\s+cover|dance\s+practice|choreography\s+video|k-?pop\s+mv|hip\s+hop\s+freestyle|rap\s+cypher|ost|original\s+soundtrack|theme\s+song|prod\.\s+by|feat\.|ft\.|remix\s+visualizer)\b/i,
  /\b(song\s+where|song\s+by|music\s+clip|singer\s+in|rapper\s+in|band\s+playing|live\s+at\s+coachella|live\s+at\s+glastonbury|live\s+at\s+wembley|rolling\s+loud|lollapalooza)\b/i,
];

const SOCIAL_HEURISTIC_PATTERNS: RegExp[] = [
  /\b(tiktok|tik\s+tok|ig\s+reel|instagram\s+reel|reels|youtube\s+short|yt\s+short|shorts\s+clip|vine\s+clip|viral\s+meme|meme\s+video|viral\s+clip|viral\s+video|influencer|youtuber|vlogger|vlog|podcast\s+clip|reaction\s+clip|prank\s+video|tiktok\s+trend|tiktok\s+dance|grwm|storytime|skit|tweet\s+video|x\s+video\s+post|reddit\s+clip|subreddit|livestream\s+fail|streamer\s+clip|mrbeast|ishowspeed|kai\s+cenat|xqc|hasanabi|penguinz0|moistcr1tikal|asmongold|logan\s+paul|ksi|sidemen)\b/i,
];

const MOVIES_TV_HEURISTIC_PATTERNS: RegExp[] = [
  /\b(movie|film|cinema|theatrical|trailer|teaser\s+trailer|tv\s+show|tv\s+series|television\s+series|sitcom|miniseries|season\s+\d+|episode\s+\d+|s\d{1,2}e\d{1,2}|finale|pilot\s+episode|post-credits|post\s+credits|deleted\s+scene|ending\s+explained|movie\s+scene|film\s+scene|tv\s+scene|monologue|cameo|blooper|behind\s+the\s+scenes|imax|70mm|letterboxd|rottentomatoes|criterion)\b/i,
  /\b(netflix|hbo|disney\+|apple\s+tv\+|prime\s+video|hulu|paramount\s+pictures|warner\s+bros|universal\s+pictures|sony\s+pictures|20th\s+century|a24|neon\s+films|marvel\s+studios|mcu|dc\s+studios|lucasfilm|pixar|dreamworks)\b/i,
  /\b(interstellar|gargantua|endurance\s+docking|inception|oppenheimer|tenet|dark\s+knight|avengers|doomsday|doctor\s+doom|iron\s+man|spider-?man|batman|superman|star\s+wars|mandalorian|andor|dune|blade\s+runner|back\s+to\s+the\s+future|delorean|flux\s+capacitor|matrix|john\s+wick|godfather|pulp\s+fiction|goodfellas|scarface|fight\s+club|shawshank|terminator|alien|predator|jurassic\s+park|lord\s+of\s+the\s+rings|harry\s+potter|breaking\s+bad|better\s+call\s+saul|sopranos|the\s+wire|game\s+of\s+thrones|house\s+of\s+the\s+dragon|stranger\s+things|the\s+boys|succession|severance|the\s+bear|peaky\s+blinders|true\s+detective|fargo|black\s+mirror|rick\s+and\s+morty|simpsons|family\s+guy|south\s+park|invincible|arcane)\b/i,
  /\b(christopher\s+nolan|quentin\s+tarantino|martin\s+scorsese|steven\s+spielberg|stanley\s+kubrick|denis\s+villeneuve|david\s+fincher|ridley\s+scott|james\s+cameron|russo\s+brothers)\b/i,
];

function findMatchedTerms(text: string, patterns: RegExp[]): string[] {
  const matches = new Set<string>();
  for (const regex of patterns) {
    const flags = regex.flags.includes('g') ? regex.flags : `${regex.flags}g`;
    const globalRegex = new RegExp(regex.source, flags);
    let m: RegExpExecArray | null;
    while ((m = globalRegex.exec(text)) !== null) {
      if (m[0]) {
        matches.add(m[0].trim().toLowerCase());
      }
      if (matches.size >= 5) break;
    }
  }
  return Array.from(matches);
}

/**
 * Fast 0ms, 0-API-quota local heuristic intent classifier.
 * Factors `subjectCategory` (Anime / Game, Movie / TV Scene, Person or Character, Viral Clip / Meme, Thing / Object)
 * directly into routing when `requestedCategory === 'auto'`.
 */
export function detectSearchIntentHeuristics(
  query: string,
  requestedCategory: SearchCategory = 'auto',
  subjectCategory?: string | null
): DetectedIntentResult {
  const cleanQuery = String(query || '').trim();
  const cleanSubjectCat = String(subjectCategory || 'any').trim().toLowerCase();

  // If the user explicitly selected a non-auto category in the UI, honor it directly
  if (requestedCategory && requestedCategory !== 'auto' && isValidSearchCategory(requestedCategory)) {
    const profile = getSearchProfile(requestedCategory);
    const reason = `Selected category profile: ${profile.label}`;
    return {
      category: requestedCategory,
      resolvedCategory: requestedCategory,
      reason,
      intentReason: reason,
      profile,
      confidence: 'high',
      source: 'explicit',
      matchedKeywords: [],
    };
  }

  if (!cleanQuery) {
    if (cleanSubjectCat === 'anime_gaming' || cleanSubjectCat === 'anime / game') {
      const profile = SEARCH_PROFILES.anime;
      const reason = 'Selected Subject Category: Anime / Game';
      return {
        category: 'anime',
        resolvedCategory: 'anime',
        reason,
        intentReason: reason,
        profile,
        confidence: 'medium',
        source: 'heuristic',
        matchedKeywords: ['anime_gaming'],
      };
    }
    if (cleanSubjectCat === 'movie_tv_scene' || cleanSubjectCat === 'movie / tv scene') {
      const profile = SEARCH_PROFILES.movies_tv;
      const reason = 'Selected Subject Category: Movie / TV Scene';
      return {
        category: 'movies_tv',
        resolvedCategory: 'movies_tv',
        reason,
        intentReason: reason,
        profile,
        confidence: 'medium',
        source: 'heuristic',
        matchedKeywords: ['movie_tv_scene'],
      };
    }
    if (cleanSubjectCat === 'viral_clip_meme' || cleanSubjectCat === 'viral clip / meme') {
      const profile = SEARCH_PROFILES.social;
      const reason = 'Selected Subject Category: Viral Clip / Meme';
      return {
        category: 'social',
        resolvedCategory: 'social',
        reason,
        intentReason: reason,
        profile,
        confidence: 'medium',
        source: 'heuristic',
        matchedKeywords: ['viral_clip_meme'],
      };
    }
    const profile = SEARCH_PROFILES.general;
    const reason = 'Empty query — using General profile';
    return {
      category: 'general',
      resolvedCategory: 'general',
      reason,
      intentReason: reason,
      profile,
      confidence: 'low',
      source: 'fallback',
      matchedKeywords: [],
    };
  }

  // 1. Check Unfiltered / Adult / 18+ / NSFW first
  const unfilteredHits = findMatchedTerms(cleanQuery, UNFILTERED_HEURISTIC_PATTERNS);
  if (unfilteredHits.length > 0) {
    const profile = SEARCH_PROFILES.unfiltered;
    const reason = `Matched adult/18+/NSFW keywords (${unfilteredHits.slice(0, 3).join(', ')})`;
    return {
      category: 'unfiltered',
      resolvedCategory: 'unfiltered',
      reason,
      intentReason: reason,
      profile,
      confidence: 'high',
      source: 'heuristic',
      matchedKeywords: unfilteredHits,
    };
  }

  // 2. Score remaining categories by keyword match count so multi-signal queries route to the strongest match
  const animeHits = findMatchedTerms(cleanQuery, ANIME_HEURISTIC_PATTERNS);
  const gamingHits = findMatchedTerms(cleanQuery, GAMING_HEURISTIC_PATTERNS);
  const musicHits = findMatchedTerms(cleanQuery, MUSIC_HEURISTIC_PATTERNS);
  const socialHits = findMatchedTerms(cleanQuery, SOCIAL_HEURISTIC_PATTERNS);
  const moviesTvHits = findMatchedTerms(cleanQuery, MOVIES_TV_HEURISTIC_PATTERNS);

  // Factor subjectCategory directly into routing when requestedCategory === 'auto'
  const isAnimeGamingSubject =
    cleanSubjectCat === 'anime_gaming' ||
    cleanSubjectCat === 'anime' ||
    cleanSubjectCat === 'gaming' ||
    cleanSubjectCat === 'anime / game';
  const isMovieTvSubject =
    cleanSubjectCat === 'movie_tv_scene' ||
    cleanSubjectCat === 'movies_tv' ||
    cleanSubjectCat === 'movie / tv scene';
  const isViralSocialSubject =
    cleanSubjectCat === 'viral_clip_meme' ||
    cleanSubjectCat === 'social' ||
    cleanSubjectCat === 'viral clip / meme';
  const isPersonSubject =
    cleanSubjectCat === 'person_or_character' ||
    cleanSubjectCat === 'person or character';
  const isThingObjectSubject =
    cleanSubjectCat === 'thing_or_object' ||
    cleanSubjectCat === 'thing / object';

  const categoryCandidates: Array<{
    category: ResolvedSearchCategory;
    label: string;
    hits: string[];
    score: number;
    priority: number;
  }> = [
    {
      category: 'anime',
      label: 'anime/manga/character',
      hits: animeHits,
      score:
        animeHits.length +
        (isAnimeGamingSubject && gamingHits.length === 0 ? 2 : 0) +
        (isPersonSubject && animeHits.length > 0 ? 1 : 0),
      priority: isAnimeGamingSubject ? 10 : 5,
    },
    {
      category: 'gaming',
      label: 'gaming/stream/gameplay',
      hits: gamingHits,
      score:
        gamingHits.length +
        (isAnimeGamingSubject && gamingHits.length > 0 ? 2 : 0),
      priority: isAnimeGamingSubject && gamingHits.length > 0 ? 11 : 4,
    },
    {
      category: 'music',
      label: 'music/MV/lyrics',
      hits: musicHits,
      score: musicHits.length,
      priority: 3,
    },
    {
      category: 'social',
      label: 'social/TikTok/clip',
      hits: socialHits,
      score: socialHits.length + (isViralSocialSubject ? 2 : 0),
      priority: isViralSocialSubject ? 10 : 2,
    },
    {
      category: 'movies_tv',
      label: 'movie/TV/scene',
      hits: moviesTvHits,
      score:
        moviesTvHits.length +
        (isMovieTvSubject ? 2 : 0) +
        (isPersonSubject && moviesTvHits.length > 0 ? 1 : 0),
      priority: isMovieTvSubject ? 10 : 1,
    },
  ];

  categoryCandidates.sort((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    if (b.hits.length !== a.hits.length) {
      return b.hits.length - a.hits.length;
    }
    return b.priority - a.priority;
  });

  const best = categoryCandidates[0];
  if (best && best.score > 0) {
    const profile = SEARCH_PROFILES[best.category];
    const reason =
      best.hits.length > 0
        ? `Matched ${best.label} keywords (${best.hits.slice(0, 3).join(', ')})`
        : `Routed via Subject Category (${profile.label})`;
    return {
      category: best.category,
      resolvedCategory: best.category,
      reason,
      intentReason: reason,
      profile,
      confidence: best.score >= 2 ? 'high' : 'medium',
      source: 'heuristic',
      matchedKeywords:
        best.hits.length > 0 ? best.hits : [cleanSubjectCat || best.category],
    };
  }

  if (isThingObjectSubject) {
    const profile = SEARCH_PROFILES.general;
    const reason = 'Selected Subject Category: Thing / Object (General Web & Video)';
    return {
      category: 'general',
      resolvedCategory: 'general',
      reason,
      intentReason: reason,
      profile,
      confidence: 'medium',
      source: 'heuristic',
      matchedKeywords: ['thing_or_object'],
    };
  }

  const profile = SEARCH_PROFILES.general;
  const reason = 'No specialized category keywords matched — using General profile';
  return {
    category: 'general',
    resolvedCategory: 'general',
    reason,
    intentReason: reason,
    profile,
    confidence: 'low',
    source: 'fallback',
    matchedKeywords: [],
  };
}

/**
 * Detects search intent using fast local heuristics first (0ms, 0 API quota).
 * If no local pattern matches in `auto` mode and the query is ambiguous, optionally classifies
 * with a fast lightweight Gemini call (falling back safely to `'general'` if blocked or timed out).
 */
export async function detectSearchIntent(
  query: string,
  options: {
    requestedCategory?: SearchCategory;
    subjectCategory?: string | null;
    aiClient?: GoogleGenAI | null;
    useGeminiFallback?: boolean;
    timeoutMs?: number;
    safeSearchOff?: boolean;
  } = {}
): Promise<DetectedIntentResult> {
  // When safeSearchOff === true and (requestedCategory === 'unfiltered' OR isExplicitAdultVideoQuery(query)),
  // resolve to 'unfiltered' BEFORE 'anime' so explicit adult queries aren't misrouted as mainstream SFW 'anime'.
  if (
    options.safeSearchOff === true &&
    (options.requestedCategory === 'unfiltered' || isExplicitAdultVideoQuery(query))
  ) {
    const unfilteredHits = findMatchedTerms(String(query || ''), UNFILTERED_HEURISTIC_PATTERNS);
    const profile = SEARCH_PROFILES.unfiltered;
    const reason =
      options.requestedCategory === 'unfiltered'
        ? `Selected category profile: ${profile.label}`
        : `Matched explicit adult/18+/NSFW keywords (${unfilteredHits.slice(0, 3).join(', ') || '18+'})`;
    return {
      category: 'unfiltered',
      resolvedCategory: 'unfiltered',
      reason,
      intentReason: reason,
      profile,
      confidence: 'high',
      source: options.requestedCategory === 'unfiltered' ? 'explicit' : 'heuristic',
      matchedKeywords: unfilteredHits,
    };
  }

  let heuristicResult = detectSearchIntentHeuristics(
    query,
    options.requestedCategory || 'auto',
    options.subjectCategory
  );

  // Enforce Global Safe Mode: when safeSearchOff === false, never escalate to 'unfiltered'
  if (options.safeSearchOff === false && heuristicResult.resolvedCategory === 'unfiltered') {
    heuristicResult = {
      category: 'general',
      resolvedCategory: 'general',
      reason: 'Global Safe Mode active — filtering under General profile',
      intentReason: 'Global Safe Mode active — filtering under General profile',
      profile: SEARCH_PROFILES.general,
      confidence: 'medium',
      source: 'fallback',
      matchedKeywords: [],
    };
  }

  // If explicit category or local heuristic matched, return immediately (0ms, 0 API quota)
  if (heuristicResult.source === 'explicit' || heuristicResult.source === 'heuristic') {
    return heuristicResult;
  }

  const cleanQuery = String(query || '').trim();
  if (!cleanQuery || options.useGeminiFallback === false) {
    return heuristicResult;
  }

  // Optional fast lightweight Gemini classification when local heuristics are ambiguous
  let ai = options.aiClient || null;
  if (!ai) {
    const envKey = process.env.GEMINI_API_KEY;
    if (envKey && envKey.trim() !== '' && envKey !== 'MY_GEMINI_API_KEY') {
      try {
        ai = new GoogleGenAI({
          apiKey: envKey,
          httpOptions: {
            headers: {
              'User-Agent': 'PersonTrace-Engine/1.0',
            },
          },
        });
      } catch {
        ai = null;
      }
    }
  }

  if (!ai) {
    return heuristicResult;
  }

  const timeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : 1800;

  const prompt = `Classify the following search query into the single most accurate search category profile:
- "anime": Anime series, manga, anime characters, OVAs, AMVs, sakuga, Japanese/Chinese/Korean animation, VTubers.
- "movies_tv": Live-action or theatrical movies, TV shows, film scenes, trailers, actors, directors, episodes.
- "gaming": Video games, gameplay, walkthroughs, speedruns, boss fights, cutscenes, Twitch/Kick gaming streams, esports.
- "music": Songs, music videos (MV), lyrics, live concerts, bands, singers, rappers, soundtracks, DJ sets.
- "social": Viral clips, TikToks, Instagram Reels, YouTube Shorts, memes, influencers, YouTubers, streamers, podcasts.
- "unfiltered": Adult (18+) performers, adult actresses, NSFW/explicit video scenes, adult studios.
- "general": General web/video topics, news, tutorials, technology, objects, or products that don't fit the above.

Query: "${cleanQuery}"`;

  const responseSchema = {
    type: Type.OBJECT,
    properties: {
      category: {
        type: Type.STRING,
        description: 'One of: general, anime, movies_tv, gaming, music, social, unfiltered',
      },
      reason: {
        type: Type.STRING,
        description: 'Brief 4-10 word explanation of why this category fits',
      },
    },
    required: ['category', 'reason'],
  };

  try {
    const timeoutPromise = new Promise<null>((resolve) =>
      setTimeout(() => resolve(null), timeoutMs)
    );
    const response = await Promise.race([
      ai.models.generateContent({
        model: 'gemini-3.1-flash-lite',
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        config: {
          responseMimeType: 'application/json',
          responseSchema,
        },
      }),
      timeoutPromise,
    ]);

    if (response && response.text) {
      const raw = response.text
        .trim()
        .replace(/^```json\s*/i, '')
        .replace(/```$/i, '')
        .trim();
      const parsed = JSON.parse(raw) as { category?: string; reason?: string };
      const cat = String(parsed.category || '')
        .trim()
        .toLowerCase();
      if (
        cat === 'anime' ||
        cat === 'movies_tv' ||
        cat === 'gaming' ||
        cat === 'music' ||
        cat === 'social' ||
        cat === 'unfiltered' ||
        cat === 'general'
      ) {
        const profile = SEARCH_PROFILES[cat];
        const reason = parsed.reason
          ? `AI Intent Classifier: ${String(parsed.reason).trim()}`
          : `Classified as ${profile.label}`;
        return {
          category: cat,
          resolvedCategory: cat,
          reason,
          intentReason: reason,
          profile,
          confidence: 'medium',
          source: 'gemini',
          matchedKeywords: [],
        };
      }
    }
  } catch {
    // Fall back safely to 'general' — never fail a search because of a classifier error
  }

  return heuristicResult;
}

const EXISTING_VIDEO_KEYWORD_REGEX =
  /\b(video|videos|clip|clips|scene|scenes|trailer|teaser|episode|ep|ova|amv|mv|gameplay|walkthrough|playthrough|speedrun|cutscene|stream|live|concert|lyrics|song|short|shorts|reel|tiktok|movie|film|watch|full)\b/i;

/**
 * Lightly appends `profile.querySuffixHint` (e.g., 'anime clip' for 'anime', 'scene clip' for 'movies_tv',
 * 'gameplay clip' for 'gaming') in video mode when the user only typed a short name/query (<= 5 words),
 * didn't already include a video keyword, and `smartQueryBoost` is enabled.
 * Never alters queries when category === 'unfiltered'.
 */
export function applySmartQueryBoost(
  rawQuery: string,
  category: ResolvedSearchCategory | SearchCategory,
  options: {
    mode?: 'video' | 'videos' | 'web' | 'general' | string;
    smartQueryBoost?: boolean;
  } = {}
): string {
  const cleanQuery = String(rawQuery || '').trim();
  if (!cleanQuery) return cleanQuery;

  const resolvedCat: ResolvedSearchCategory =
    category === 'auto'
      ? detectSearchIntentHeuristics(cleanQuery, 'auto').resolvedCategory
      : isValidSearchCategory(category)
        ? category
        : 'general';

  // Never alter raw query for 'unfiltered'
  if (resolvedCat === 'unfiltered') {
    return cleanQuery;
  }

  // Only apply when smartQueryBoost is enabled (default true)
  if (options.smartQueryBoost === false) {
    return cleanQuery;
  }

  const modeStr = String(options.mode || 'video').toLowerCase();
  const isVideoMode =
    modeStr === 'video' ||
    modeStr === 'videos' ||
    modeStr === 'google_videos' ||
    modeStr === 'all';
  if (!isVideoMode) {
    return cleanQuery;
  }

  const profile = SEARCH_PROFILES[resolvedCat];
  const suffix = profile?.querySuffixHint?.trim();
  if (!suffix) {
    return cleanQuery;
  }

  const words = cleanQuery.split(/\s+/).filter(Boolean);
  if (words.length > 5) {
    return cleanQuery;
  }

  if (EXISTING_VIDEO_KEYWORD_REGEX.test(cleanQuery)) {
    return cleanQuery;
  }

  const lowerQuery = cleanQuery.toLowerCase();
  const suffixWords = suffix.toLowerCase().split(/\s+/).filter(Boolean);
  const missingSuffixWords = suffixWords.filter(
    (sw) => !new RegExp(`\\b${sw}\\b`, 'i').test(lowerQuery)
  );
  if (missingSuffixWords.length === 0) {
    return cleanQuery;
  }

  return `${cleanQuery} ${missingSuffixWords.join(' ')}`.replace(/\s+/g, ' ').trim();
}

/**
 * Normalizes a list or comma-separated string of domain names (e.g., "https://www.MyAnimeList.net/anime, crunchyroll.com")
 * into clean lowercase hostnames (`["myanimelist.net", "crunchyroll.com"]`).
 */
export function normalizeDomainList(input?: string[] | string | null): string[] {
  if (!input) return [];
  const rawList = Array.isArray(input)
    ? input.flatMap((entry) => String(entry || '').split(/[\s,;]+/))
    : String(input).split(/[\s,;]+/);

  const normalized = new Set<string>();
  for (const item of rawList) {
    const trimmed = item.trim().toLowerCase();
    if (!trimmed) continue;
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const dom = extractDomain(withProto)
      .toLowerCase()
      .replace(/^(www|m|mobile)\./, '')
      .replace(/\/+$/, '');
    if (dom && dom.includes('.') && dom.length >= 3) {
      normalized.add(dom);
    }
  }
  return Array.from(normalized);
}

/**
 * Resolves the active custom boosted domains for a given category from either:
 * - A flat `string[]` or comma-separated `string`
 * - A per-category map `Record<ResolvedSearchCategory | 'all', string[] | string>`
 */
export function resolveCustomBoostDomainsForCategory(
  category: ResolvedSearchCategory,
  customBoostDomains?: CustomBoostDomainsMap | string[] | string | null
): string[] {
  if (!customBoostDomains) return [];
  if (typeof customBoostDomains === 'string' || Array.isArray(customBoostDomains)) {
    return normalizeDomainList(customBoostDomains);
  }
  if (typeof customBoostDomains === 'object') {
    const categorySpecific = normalizeDomainList(customBoostDomains[category]);
    const globalAll = normalizeDomainList(customBoostDomains.all);
    const generalFallback =
      category !== 'general' ? [] : normalizeDomainList(customBoostDomains.general);
    return Array.from(new Set([...categorySpecific, ...globalAll, ...generalFallback]));
  }
  return [];
}

/**
 * Extracts a clean, normalized lowercase hostname (stripping leading `www.`, `m.`, `mobile.`).
 */
export function extractNormalizedHostname(urlOrDomain?: string | null): string {
  const raw = String(urlOrDomain || '').trim().toLowerCase();
  if (!raw) return '';
  try {
    const withProto = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    const parsed = new URL(withProto);
    return parsed.hostname.toLowerCase().replace(/^(www|m|mobile)\./, '');
  } catch {
    return raw
      .replace(/^https?:\/\//i, '')
      .replace(/^(www|m|mobile)\./, '')
      .split('/')[0]
      .split('?')[0]
      .toLowerCase();
  }
}

/**
 * Checks whether a URL or domain matches any domain in a normalized domain list using exact normalized hostname matching.
 */
export function urlMatchesDomainList(urlOrDomain: string, domainList: string[]): boolean {
  if (!urlOrDomain || !Array.isArray(domainList) || domainList.length === 0) {
    return false;
  }
  const host = extractNormalizedHostname(urlOrDomain);
  if (!host) return false;
  return domainList.some((d) => {
    const cleanTarget = d.toLowerCase().replace(/^(www|m|mobile)\./, '');
    return host === cleanTarget || host.endsWith(`.${cleanTarget}`);
  });
}

/**
 * Checks whether a URL belongs to YouTube (`youtube.com` or `youtu.be`).
 */
export function isYoutubeDomainUrl(urlOrDomain?: string | null): boolean {
  const host = extractNormalizedHostname(urlOrDomain);
  if (!host) return false;
  return (
    host === 'youtube.com' ||
    host.endsWith('.youtube.com') ||
    host === 'youtu.be' ||
    host === 'youtube-nocookie.com'
  );
}

/**
 * Checks whether a URL is a profile-only social link (`x.com`, `twitter.com`, `instagram.com`, `threads.net`)
 * rather than a direct video/post/status URL.
 */
export function isProfileOnlySocialLink(urlStr?: string | null): boolean {
  const trimmed = String(urlStr || '').trim();
  if (!trimmed) return false;
  try {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const parsed = new URL(withProto);
    const host = parsed.hostname.toLowerCase().replace(/^(www|m|mobile)\./, '');
    const path = parsed.pathname.toLowerCase();

    if (
      host === 'x.com' ||
      host.endsWith('.x.com') ||
      host === 'twitter.com' ||
      host.endsWith('.twitter.com')
    ) {
      // Direct tweet/video URLs contain /status/ or /i/videos/
      return !/\/(status|statuses|i\/videos|video)\//i.test(path);
    }

    if (host === 'instagram.com' || host.endsWith('.instagram.com')) {
      // Direct post/reel/video URLs contain /reel/, /reels/, /p/, or /tv/
      return !/\/(reel|reels|p|tv)\//i.test(path);
    }

    if (host === 'threads.net' || host.endsWith('.threads.net')) {
      return !/\/post\//i.test(path);
    }

    if (host === 'tiktok.com' || host.endsWith('.tiktok.com')) {
      // Bare @username profile without /video/
      return /^\/@[^/]+\/?$/i.test(path);
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * Checks whether a URL points to a direct video watch/clip/scene page (as opposed to a bare profile,
 * homepage, or text biography).
 */
export function isDirectVideoPageUrl(
  urlStr?: string | null,
  item?: { isVideo?: boolean; duration?: string }
): boolean {
  const trimmed = String(urlStr || '').trim();
  if (!trimmed) return false;
  if (isProfileOnlySocialLink(trimmed)) return false;

  try {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const parsed = new URL(withProto);
    const pathAndQuery = `${parsed.pathname}${parsed.search}`.toLowerCase();

    if (
      /(\/watch\b|view_video\.php|[?&]viewkey=|\/video\/|\/videos\/|\/video-|\/scene\/|\/scenes\/|\/clip\/|\/clips\/|\/movie\/|\/movies\/|\/embed\/|\/v\/|\/shorts\/|\/reel\/|\/reels\/|\/post\/show\/|\/status\/\d+)/i.test(
        pathAndQuery
      )
    ) {
      return true;
    }

    if (item?.duration && String(item.duration).trim().length > 0) {
      return true;
    }
  } catch {
    // ignore URL parse error
  }

  return false;
}

const INTENT_ENVELOPE_DELIMITER = '||__FT_INTENT__||';

export type SearchDepthMode = 'standard' | 'deep';

export interface PackedIntentPayload {
  legacySubjectCategory?: string;
  category?: SearchCategory;
  smartQueryBoost?: boolean;
  customBoostDomains?: CustomBoostDomainsMap | string[] | string;
  customBlockedDomains?: string[] | string;
  searchDepth?: SearchDepthMode;
  searchRound?: number;
  excludeUrls?: string[];
}

/**
 * Packs intent routing parameters into `subjectCategory` so routes that forward `subjectCategory`
 * transparently pass `category`, `smartQueryBoost`, `customBoostDomains`, and `customBlockedDomains`.
 */
export function packIntentRoutingEnvelope(
  legacySubjectCategory: string,
  payload: Omit<PackedIntentPayload, 'legacySubjectCategory'>
): string {
  try {
    return `${legacySubjectCategory || 'any'}${INTENT_ENVELOPE_DELIMITER}${JSON.stringify(payload)}`;
  } catch {
    return legacySubjectCategory || 'any';
  }
}

/**
 * Unpacks an intent routing envelope from `subjectCategory` if present.
 */
export function unpackIntentRoutingEnvelope(rawSubjectCategory?: string | null): PackedIntentPayload {
  const str = String(rawSubjectCategory || '').trim();
  if (!str) {
    return { legacySubjectCategory: 'any' };
  }
  if (str.includes(INTENT_ENVELOPE_DELIMITER)) {
    const [legacyPart, jsonPart] = str.split(INTENT_ENVELOPE_DELIMITER);
    try {
      const parsed = JSON.parse(jsonPart) as Omit<PackedIntentPayload, 'legacySubjectCategory'>;
      return {
        legacySubjectCategory: legacyPart || 'any',
        ...parsed,
      };
    } catch {
      return { legacySubjectCategory: legacyPart || 'any' };
    }
  }
  if (isValidSearchCategory(str)) {
    return {
      legacySubjectCategory: 'any',
      category: str,
    };
  }
  return { legacySubjectCategory: str };
}
