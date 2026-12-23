# Confidence calibration eval

Offline, labeled evaluation of PersonTrace's candidate-confidence scoring.
No network and no API keys: it runs the deterministic fallback clusterer
(and replays any recorded Gemini payloads) against synthetic fixtures, so
it is safe to run in CI on every push.

```bash
bun run eval:confidence            # print the report
bun run eval:confidence -- --check # exit 1 if regression gates fail (CI)
bun run eval:confidence -- --write # also write latest-report.json/.md
```

## What it measures

- **Threshold metrics** at confidence 35/50/60/75, using the top candidate
  per case: accuracy, precision, recall, false positives per case, and
  false-discovery rate. A candidate counts as correct when ≥75% of its
  sources truly describe the seed person.
- **The critical error**: a wrong-person candidate at high confidence
  (≥60). The regression gate budget for this is **zero** on this dataset.
- **Calibration bins**: mean predicted confidence vs observed candidate
  correctness per band, plus a Brier score.
- **Source-level clustering quality**: mean precision/recall of the top
  candidate's sources against ground truth.

Gates live in `REGRESSION_GATES` in `runEval.ts`. Recorded-Gemini fixtures
gate only on high-confidence false positives (the fixture set is small);
the deterministic set gates on accuracy and Brier score too.

## Dataset

`dataset.json` — 42 cases, all people/organizations/emails/domains
fictional. Categories: clear matches, same-name homonyms, alias/spelling
variants, sparse evidence, conflicting signals, username-only seeds, and
email/domain seeds. Each source carries a `samePerson` ground-truth label.

To add a case, append an object with a unique `id`, `category`,
`description`, `seed`, and labeled `sources`. Prefer fictional people; if
you must use a public figure, keep snippets generic. To evaluate the Gemini
path offline, add a `recordedGemini` field containing a raw model JSON
payload for that case — it is replayed through
`normalizeDisambiguationResult`, including confidence calibration.

## Limitations

Synthetic snippets are cleaner than real search results, so absolute
numbers overstate real-world accuracy. The set is for regression detection
and relative calibration (which evidence should raise/lower confidence, and
by roughly how much), not a claim that "~80% confidence" is literally
right 80% of the time in the wild. Grow it with anonymized real failures
as they are found.
