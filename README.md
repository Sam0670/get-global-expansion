# GET · Global Expansion Team site (prototype)

Trilingual (EN / PT / ES) tracker for the Global Expansion Team: rotating globe, pipeline by stage,
one page per country or jurisdiction, and a directory of recognized Masonic and para-Masonic bodies
kept up to date by a weekly robot.

## Open it

**Live site:** https://sam0670.github.io/get-global-expansion/

`dist/get-prototype.html` is the whole site in one file: it also works when opened straight from disk. In this prototype,
changes are saved only in that browser.

## Layout

| Path | What it is |
|---|---|
| `index.html`, `src/` | The site (plain HTML/CSS/JS, no build tools needed) |
| `src/i18n.js`, `src/i18n-directory.js` | All interface text in English, Portuguese and Spanish |
| `src/data.js` | Jurisdictions imported from `GE_Next_steps.xlsx` |
| `data/directory.json` | Masonic / para-Masonic bodies per country (**entries with `example: true` are fictional**) |
| `data/recognition_sources.json` | Official recognition lists (CGMNA, CMI, UGLE): fill in each `url` |
| `data/review_queue.json` | Suggestions written by the robot, waiting for a person |
| `robot/` | The weekly robot (Python) and its tests |
| `.github/workflows/robot.yml` | Runs the robot every Monday on GitHub Actions |
| `build.py` | Rebuilds `dist/get-prototype.html` (`python build.py`) |

## The robot

It **never changes the directory by itself**. Every week it adds suggestions to the review queue:

- a leader's term has ended or ends within 45 days;
- an official page changed, or failed to load 3 weeks in a row;
- a body left or joined a recognition list;
- with an Anthropic API key (repository secret `ANTHROPIC_API_KEY`): who the leader is now and the
  official contact, read from the changed page, with the sentence quoted as evidence.

Run it by hand:

```bash
pip install -r robot/requirements.txt pytest
python -m pytest -q robot/tests
python robot/robot.py --data data --no-ai
```
