# Top-6k Frequency Baseline Licenses & Provenance

The compressed frequency rank tables in this directory (`en_top6k.json.gz`, `ja_top6k.json.gz`, `de_top6k.json.gz`) are derived strictly from open, license-clean sources and canonicalized to our pure-CPU runtime lemmatizers:

- **Word frequency rankings**: Derived from [`wordfreq`](https://github.com/rspeer/wordfreq) (Apache-2.0 code; Exquisite Corpus frequency lists under CC-BY-SA 4.0 / Creative Commons Attribution-ShareAlike 4.0 International).
- **English & German lemmatization alignment**: Canonicalized via [`simplemma`](https://github.com/adbar/simplemma) (MIT License).
- **Japanese lemmatization alignment**: Canonicalized via [`fugashi`](https://github.com/polm/fugashi) (MIT License) + [`unidic-lite`](https://github.com/polm/unidic-lite) (MIT / BSD / GPL / LGPL multi-licensed UniDic distribution).

These files contain only `(lemma -> integer_rank)` mappings (no raw copyrighted text excerpts) and are used locally by `services/worker/pipelines/coverage_baseline.py` to compute honest 3-layer baseline lexical coverage without external API calls.
