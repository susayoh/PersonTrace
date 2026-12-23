import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifySourceCategory,
  extractDiscoveredIdentifiers,
  extractHandlesFromSources,
} from './entityExtractors';
import type { DisambiguatedSource } from '../types/persontrace';

const SAM_ALTMAN_SOURCES: DisambiguatedSource[] = [
  {
    title: 'Sam Altman - Wikipedia',
    url: 'https://en.wikipedia.org/wiki/Sam_Altman',
    snippet: 'Samuel Harris Altman is an American entrepreneur and CEO of OpenAI. Previously president of Y Combinator and studied at Stanford.',
    domain: 'en.wikipedia.org',
  },
  {
    title: 'Sam Altman (@sama) / X',
    url: 'https://x.com/sama',
    snippet: 'CEO of OpenAI. Building AGI.',
    domain: 'x.com',
  },
  {
    title: 'Sam Altman - Forbes',
    url: 'https://www.forbes.com/profile/sam-altman/',
    snippet: 'Sam Altman is the CEO and co-founder of OpenAI and former Y Combinator president.',
    domain: 'forbes.com',
  },
  {
    title: 'Sam Altman | Britannica Money',
    url: 'https://www.britannica.com/money/Sam-Altman',
    snippet: 'American entrepreneur who became CEO of OpenAI after leading Y Combinator.',
    domain: 'britannica.com',
  },
  {
    title: 'Who is Sam Altman? | Al Jazeera',
    url: 'https://www.aljazeera.com/news/2023/11/20/who-is-sam-altman',
    snippet: 'OpenAI CEO Sam Altman previously ran startup accelerator Y Combinator.',
    domain: 'aljazeera.com',
  },
  {
    title: 'Sam Altman profile - Business Insider',
    url: 'https://www.businessinsider.com/sam-altman-profile',
    snippet: 'The OpenAI co-founder studied computer science at Stanford University. Contact press@openai.com.',
    domain: 'businessinsider.com',
  },
  {
    title: 'Sam Altman | The Guardian',
    url: 'https://www.theguardian.com/technology/sam-altman',
    snippet: 'Coverage of OpenAI CEO Sam Altman.',
    domain: 'theguardian.com',
  },
  {
    title: 'Explore / X',
    url: 'https://x.com/explore',
    snippet: 'Trending topics on X',
    domain: 'x.com',
  },
  {
    title: 'OpenAI Blog',
    url: 'https://openai.com/index/sam-altman/',
    snippet: 'Leadership update from OpenAI CEO Sam Altman.',
    domain: 'openai.com',
  },
];

test('classifySourceCategory maps Wikipedia, Britannica, X, Forbes, Al Jazeera, GitHub accurately', () => {
  assert.equal(classifySourceCategory('https://en.wikipedia.org/wiki/Sam_Altman', 'en.wikipedia.org'), 'Reference / Wiki');
  assert.equal(classifySourceCategory('https://www.britannica.com/money/Sam-Altman', 'britannica.com'), 'Reference / Wiki');
  assert.equal(classifySourceCategory('https://x.com/sama', 'x.com'), 'Social / Profiles');
  assert.equal(classifySourceCategory('https://www.linkedin.com/in/janedoe', 'linkedin.com'), 'Social / Profiles');
  assert.equal(classifySourceCategory('https://www.forbes.com/profile/sam-altman/', 'forbes.com'), 'News & Media');
  assert.equal(classifySourceCategory('https://www.aljazeera.com/news/test', 'aljazeera.com'), 'News & Media');
  assert.equal(classifySourceCategory('https://www.businessinsider.com/test', 'businessinsider.com'), 'News & Media');
  assert.equal(classifySourceCategory('https://www.theguardian.com/technology/test', 'theguardian.com'), 'News & Media');
  assert.equal(classifySourceCategory('https://github.com/octocat', 'github.com'), 'Developer / Code');
  assert.equal(classifySourceCategory('https://customsite.example/bio', 'customsite.example'), 'Other Web');
});

test('extractHandlesFromSources extracts @sama and profile URLs while filtering emails and reserved routes', () => {
  const handles = extractHandlesFromSources([
    ...SAM_ALTMAN_SOURCES,
    {
      title: 'Jane Doe GitHub',
      url: 'https://github.com/janedoe',
      snippet: 'Email me at jane@example.org',
      domain: 'github.com',
    },
    {
      title: 'LinkedIn Profile',
      url: 'https://www.linkedin.com/in/jane-doe-dev/',
      snippet: 'Engineer',
      domain: 'linkedin.com',
    },
  ]);

  const names = handles.map((h) => h.handle);
  assert.ok(names.includes('sama'));
  assert.ok(names.includes('janedoe'));
  assert.ok(names.includes('jane-doe-dev'));
  assert.ok(!names.includes('explore'));
  assert.ok(!names.includes('openai.com'));
  assert.ok(!names.includes('example.org'));
});

test('extractDiscoveredIdentifiers pulls @sama, pivotable domains, orgs, and roles', () => {
  const discovered = extractDiscoveredIdentifiers(SAM_ALTMAN_SOURCES, 'Sam Altman');
  assert.ok(discovered.handles.some((h) => h.handle === 'sama' && h.platformHint === 'X / Twitter'));
  assert.ok(discovered.orgs.includes('OpenAI'));
  assert.ok(discovered.orgs.includes('Y Combinator'));
  assert.ok(discovered.orgs.includes('Stanford'));
  assert.ok(discovered.roles.includes('CEO'));
  assert.ok(discovered.domains.some((d) => d.domain === 'openai.com'));
  // Generic major news/reference platforms should not crowd pivotable domain buttons
  assert.ok(!discovered.domains.some((d) => d.domain === 'en.wikipedia.org'));
  assert.ok(!discovered.domains.some((d) => d.domain === 'forbes.com'));
});

test('extractDiscoveredIdentifiers excludes junk reference, dictionary, and medical domains', () => {
  const noisySources: DisambiguatedSource[] = [
    ...SAM_ALTMAN_SOURCES,
    { title: 'WebMD entry', url: 'https://www.webmd.com/health/test', snippet: 'Medical info', domain: 'webmd.com' },
    { title: 'Drugs.com', url: 'https://www.drugs.com/test', snippet: 'Drug reference', domain: 'drugs.com' },
    { title: 'Cambridge Dictionary', url: 'https://dictionary.cambridge.org/dictionary/english/sam', snippet: 'Definition', domain: 'dictionary.cambridge.org' },
    { title: 'Merriam-Webster', url: 'https://www.merriam-webster.com/dictionary/alt', snippet: 'Definition', domain: 'merriam-webster.com' },
    { title: 'French Wikipedia', url: 'https://fr.wikipedia.org/wiki/Sam_Altman', snippet: 'Bio', domain: 'fr.wikipedia.org' },
    { title: 'Mayo Clinic', url: 'https://www.mayoclinic.org/diseases-conditions/test', snippet: 'Health', domain: 'mayoclinic.org' },
    { title: 'Personal site', url: 'https://blog.samaltman.com/posts', snippet: 'Essays by Sam Altman', domain: 'blog.samaltman.com' },
  ];

  const discovered = extractDiscoveredIdentifiers(noisySources, 'Sam Altman');
  const doms = discovered.domains.map((d) => d.domain);
  assert.ok(doms.includes('openai.com'));
  assert.ok(doms.includes('blog.samaltman.com'));
  for (const junk of [
    'webmd.com',
    'drugs.com',
    'dictionary.cambridge.org',
    'merriam-webster.com',
    'fr.wikipedia.org',
    'en.wikipedia.org',
    'mayoclinic.org',
  ]) {
    assert.ok(!doms.includes(junk), `Expected junk domain "${junk}" to be excluded`);
  }
});
