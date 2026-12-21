# Local pilot record

Use one copy per attempt, including a decline or abandoned setup. Follow the [pilot guide](../PILOT.md). Keep this record, source, downloads and reviewer identity in approved local storage.

## Before inspecting the product

| Record | Fill in |
| --- | --- |
| Anonymous attempt code, date, role and authorization scope | |
| Decision agreed by product and design system owners | |
| Expected outcome using the usual process | |
| Baseline method, measured minutes or labeled estimate | |
| Source root, revision and any uncommitted changes | |
| Files chosen independently before either inventory | |
| Expected locations and counts of system uses, native alternatives, meaningful overrides, wrappers and out-of-scope controls | |

For timing comparisons, set the same stop condition in advance, such as a recommendation with source evidence and one risk. Use separate reviewers or comparable tasks. Record prior exposure and keep estimates separate from measurements.

**Shared stop condition** ______

| Method | Reviewer or task, prior exposure | Cumulative seconds to decision | Decision and supporting source | Misses, risks or reason for stopping |
| --- | --- | ---: | --- | --- |
| Usual method, such as an exact import search | | | | |
| Scanner, including setup and verification | | | | |

Claim a time saving only if both methods reached the same supported decision under comparable conditions and you measured both times. Leave an unreached time blank. If the scanner changed the decision, record which evidence the usual method missed.

## First attempt

Start the timer before checking the build. Record cumulative seconds across attempts, including practice, setup, manifest preparation, retries and support. Keep the original start time. Note interruptions, any excluded breaks and when author help began. Leave unreached times blank and record why you stopped.

First output means a completed product scan. Record trust only after checking scope, mapping, failures and the preselected examples. A result at 900 seconds with source checks still pending has no trust time yet.

| Milestone | Cumulative seconds | Help, delay or failure |
| --- | ---: | --- |
| Installed and practice example confirmed | | |
| Manifest prepared and scope checked | | |
| First product result | | |
| First trustworthy result | | |
| First decision supported by source evidence | | |

**Setup** — unaided / assisted / abandoned / declined / prepared example only

**Review** — independent human / AI-assisted human / scanner author / automated / pending

**Build** — scanner version, trusted archive SHA-256 and source of that reference, installed-file check, Node and npm versions, lockfile or absence, setup fingerprint if available ______

**Frozen inputs** — command, manifest version and fingerprint, optional catalog filename, fingerprint and modes, seed ______

## Scope and accuracy

| Check | Evidence and discrepancies |
| --- | --- |
| Parsed / eligible source files and separately missing or excluded files | |
| System sites + native alternatives / total JSX and important UI outside scope | |
| Unsafe suggestion or exception and behavior to preserve | |
| Repeated style, possible library need or intentional layout | |

### Source check before the decision

Use only the preselected files. Record the revision, number of files chosen and checked, any changes to the original expectations, and skipped files with reasons ______

**Location evidence** — private site list / findings only / unavailable. Record each expected site once. Expected = matched + missed + unresolved. Count an incorrect component or kind as one miss and one extra. A matching site with a wrong override category is a match plus a separate classification error. Without a location, mark the site unresolved even if an expected override finding is missing. Use a blank for a check you could not run and zero for a checked group with none.

| Expected in parsed files | Expected | Matched | Missed | Unresolved |
| --- | ---: | ---: | ---: | ---: |
| System with a meaningful override | | | | |
| System with class only | | | | |
| System with no finding | | | | |
| Native alternative | | | | |

**Reverse check** — reported rows checked in those files ____ · extra system ____ · extra native ____ · unresolved reported rows ____ · wrong override categories ____ · negative controls checked and outcome ____

Keep discrepancies and source locations private. This check does not change the random draw or establish whole-product recall.

### Review of reported findings

**Private evidence** — date, reviewer role, independence and assistance, original source snapshot, report and private worksheet locations ______

Use **Save private worksheet** before leaving the review. It preserves individual answers. Compare its sample groups with `componentSampleByGroup` in the aggregate feedback JSON. These three groups partition the original draw. Keep extra probes and token checks separate.

| Component sample | Drawn | Both answers | Correct | Incorrect | Unsure | Accuracy unanswered |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Native alternatives | | | | | | |
| Meaningful overrides | | | | | | |
| Class only | | | | | | |
| Total | | | | | | |

**Accuracy status** — pending / incomplete / below floor / verified by independent reviewer. Require both answers at all 50 positions and at least 45 correct for independent verification. Unsure counts against the floor. Unobserved groups remain untested. Note discrepancies and skipped checks ______

If worksheet downloads are unavailable, copy one row per position below. Fill it from the original **Component sample** in draw order. Keep this fallback private.

| Position | File, line, column | Group | Correct / incorrect / unsure | Action | Source check, safety or exception |
| ---: | --- | --- | --- | --- | --- |
| 1 | | | | | |

## Outcome and follow-up

- **Setup recheck** — match / changed / unverified, differences and checks omitted ______

- **Decision afterward** — change product / change library / document exception / investigate / no change / cannot tell
- **Difference from the baseline** — new evidence, minutes saved or lost, no benefit or harm, and whether the decision changed ______
- **Actual action** — date and private pointer to a change, documented exception or no-action decision ______
- **Comparison** — expected and observed differences in counts, follow-up revision, original site → replacement / removed / outside scope / unresolved, affected callers, UI and accessibility evidence, missing checks and risks ______
- **Next ordinary product change** — date, voluntary rerun without prompting, assistance and result. Mark pending until this opportunity occurs. Record failures and what kept the team from using the result. A requested comparison is separate ______

## Optional summary for authorized retention

Only retain or share what your organization permits. Omit names, paths, source, free-text notes, screenshots, reports and private worksheets. Review even aggregate counts for sensitivity.

Attempt code ____ · setup outcome and minutes to usable result ____ · assistance ____ · parse coverage ____ · reviewer type and accuracy status ____ · correct / total, unsure and misses ____ · decision category and action taken ____ · baseline comparison ____ · voluntary rerun yes / no / pending ____ · unresolved risk category ____
