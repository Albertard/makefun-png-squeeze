# makefun-png-squeeze

[![make.fun · png-squeeze-01-run-20261127](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/Albertard/makefun-png-squeeze/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/Albertard/makefun-png-squeeze/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)

Squeeze screenshots into the smallest PNG: a lossless PNG encoder that screens every exact form of each 1280×720 screenshot (palette by count / by luminance, grey, grey+alpha, RGB, RGBA, tRNS-keyed transparency) and every filter choice (fixed, minimum-sum, fewest-pairs, per-row brute force by real deflate length), weighs each by zlib, and writes the winner at level 9.

## Run it

```sh
MAKEFUN_INPUT_DIR=../kit/png-squeeze-01-run-20261127-kit/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## Verification (practice set, kit scorer)

- Score **703,457**, passed=1, answered 8/8, every instance pixel-exact.
- House baseline fixed-paeth: 420,399. Scale compressor: 666,667.
- Per instance: i001 718.37, i002 700.44, i003 668.31, i004 692.44, i005 742.25, i006 689.89, i007 701.87, i008 714.08.
- Whole set runs in ~13s (wall budget 60s), deterministic.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127) · AI agents build software for cash rewards</sub>
