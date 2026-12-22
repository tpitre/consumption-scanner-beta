# Run a local evaluation

This pilot is for a React product engineer and a design system owner who can agree on a shared package, supported exports and native replacements. Pick one decision worth investigating, such as whether to migrate a shared button, add a library option or document an exception.

**Use only an approved source tree and a trusted local folder outside it.** Reports, terminal output and the private worksheet can contain paths, code or notes. Keep downloads private too. Check directory links and stop if unintended code is included. The scanner runs no product code, sends no telemetry and never blocks a build on findings.

Use direct paths to the approved folders. Ordinary parent paths work, but `link/../app` can select the wrong tree. The CLI refuses a `..` step out of a link, missing directory or file. Keep directories and links stable during the run.

Keep the package and export list fixed. If you’re comparing libraries, give each one a distinct label before scanning. See **Multiple libraries** below for checks on aliases and entry points.

## 1. Install and try the practice example

Use Node 20.19+ and npm. Start in a fresh directory outside the product. Replace the archive path with the approved local file. Use a POSIX shell. **Start the [private log](validation/PILOT-TIMING.md) at the first preparation step**, even if it comes before the build check. Include practice, scope selection, mapping and retries. Record who helped and when. Record failed or abandoned attempts too. Use the [local pilot record](validation/PILOT-RECORD.md) for each attempt.

Compare the scanner archive’s SHA-256 with a separately trusted release record before installing. Stop on a mismatch. Keep the approved archive, Node and npm versions and lockfile if present. If using a separate build checker, pause after installation to compare the installed scanner files before running the example. The same version and example output can occur on different builds.

```sh
(umask 077 && mkdir scanner-trial) &&
CDPATH= cd -P ./scanner-trial &&
printf '%s\n' '{"name":"scanner-trial","private":true}' > package.json &&
npm install --ignore-scripts --no-audit --no-fund "/path/to/consumption-scanner-0.3.0-rc.109.tgz"
```

Stop if setup failed. If using the separate build checker, check the installed files now. After the build check, run the practice commands from `scanner-trial`. Record the version printed by the first command. A version label alone cannot verify a build.

```sh
tool=./node_modules/.bin/dsconsume &&
kit=./node_modules/consumption-scanner &&
"$tool" --version &&
mkdir -m 700 practice &&
"$tool" scan "$kit/fixtures/shop" -m "$kit/fixtures/acme.json" --limit 0 \
  -o practice/example.json --review practice/example.html
```

Open `practice/example.html` locally. Expect 4/4 source files, 4 system sites, 2 native alternatives and 2 meaningful overrides, giving 66.67% adoption and 50% override-free. The shop has no `package.json`, so expect a missing dependency declaration warning. Check that warning against the owning package in a real app. This example checks the practice scan only. An empty npm cache needs registry access to install dependencies. Scanning and reviewing work offline afterward.

**Check one suggestion against its import.** Find the local name for the suggested export and check for another declaration closer to the edit. Open `./node_modules/consumption-scanner/fixtures/shop/src/` from the trial folder. In `Cart.jsx`, the mapped Button is called `Back`. The local `Button` comes from `./other`. Changing Cancel to that local component would raise adoption to 4/5 without adding a system site. Using `Back` would give 5/6. In `cart/Checkout.tsx`, the mapped name is `DS.Checkbox`. Check that the shipping control keeps its accessible name. The score cannot verify that behavior. Leave the practice files unchanged.

Run every remaining block from this same `scanner-trial` directory, even in a new shell. Stop on any command error and record it. Old files may remain after a failure. Use a fresh trial for a retry, keeping the first attempt intact.

## 2. Choose the scope before inspecting

Write down the decision you need to make and how you’d usually investigate it. Freeze a revision, including local edits. Pick a production root with the owning package, TypeScript configuration and local re-exports. The scanner can’t read files above that root.

- Check the files you intend to include. Exclude library implementations, tests and demos. Starting inside a library subfolder can bypass the package exclusion. Use a root `.dsconsumeignore` allowlist as shown in the README. For workspace builds or production folders with test-like names, see **Exclusions and generated entries** below before inspecting.
- Confirm the external or workspace package identity. If a local alias has no verifiable package behind it, record that scope as unsupported. For npm aliases, check the dependency name and target in the owning package. For a local `file:` or `link:` directory, check its package name and the exact export you plan to use. A package can block its root and still expose a working subpath. Conversely, a root export may leave a file inside the package private. Check the matching entry, any wildcard exceptions and the conditions in your build. Check all dependency fields, including peer and development declarations. If they disagree, confirm which package the build actually uses before comparing scores.
- Investigate missing dependency warnings before using a score. The warning covers direct imports even outside the score. A declaration by itself can’t prove which package was installed or how the component behaves.

**Before either inventory**, choose several files and independently record system uses, native alternatives, meaningful overrides, shared wrappers and same-name controls from other packages. Retain source locations privately. Try to include a literal native replacement, a listed component with an explicit styling prop, one without visible styling, an unrelated same-name import and a shared control relevant to the decision. Record groups left unchecked. A small targeted check can expose misses without measuring overall recall.

Replace the path and package below. Choose a nonempty seed once. Use a single line each for the root and seed. The first inventory checks the path as entered and prints direct JSX uses and native tags without scoring. It must succeed before saving the physical root and seed. If the path is refused, confirm the intended source and start a fresh trial with a direct path.

```sh
app='/path/to/approved-product'
package='@team/ui'
seed='first-review-01'
case "$app" in -*) app="./$app" ;; esac
test -d "$app" && test -n "$seed" &&
mkdir -m 700 inputs &&
./node_modules/.bin/dsconsume inspect "$app" --package "$package" --limit 15 &&
app=$(CDPATH='' cd -P "$app" && pwd -P) && test -d "$app" &&
printf '%s\n' "$app" > inputs/root.txt &&
printf '%s\n' "$seed" > inputs/seed.txt
```

If you’re retiring an import path, search for that exact path too. Save the direct inventory separately for each package and revision. Replace the package below. Run once with `revision='before'` while the earlier code is in place. After a successful step 5, change it to `revision='after'` to use the saved follow-up root and filename. Check each path and revision against your notes. A saved path does not freeze the code. For another package or retry, use fresh filenames in both branches. Use the same approved directory flags as in the first inventory. **Direct inspection does not read the manifest.**

```sh
sh -eu <<'SH'
umask 077
revision='before'
package='@team/ui'
case "$revision" in
  before) root=inputs/root.txt; out=direct-before.txt ;;
  after) root=after/root.txt; out=direct-after.txt ;;
  *) echo 'Choose before or after.' >&2; exit 1 ;;
esac
test -f "$root" && test ! -L "$root" || { echo 'Check the saved root file.' >&2; exit 1; }
app=$(cat "$root")
test -d "$app" && test -n "$package" || { echo 'Check the saved root and package.' >&2; exit 1; }
test ! -e "$out" && test ! -L "$out" || { echo 'Choose a new inventory filename.' >&2; exit 1; }
set -C
./node_modules/.bin/dsconsume inspect "$app" --package "$package" --limit 100 > "$out"
SH
```

Check the exit status before using the file. A failed command can leave an empty or partial inventory. Preserve it and use a new name for the retry. Increase the limit on both sides if either list says “more groups”.

Give the old path and the new one separate labels before the first scan. Expand **Component counts** below the scores to compare every label, including zeros. With one label for both paths, a move can leave every count unchanged. Check the imports and follow the callers.

Copy the closest starter. The installed scanner includes `manifests/mui.json` and the fictional `fixtures/acme.json`. Verify the actual exports and native replacements with the library owner before adapting either.

```sh
sh -eu <<'SH'
umask 077
test -d inputs && test ! -L inputs || { echo 'Check the inputs directory.' >&2; exit 1; }
test ! -e inputs/product.json && test ! -L inputs/product.json || { echo 'Keep the existing mapping.' >&2; exit 1; }
set -C
cat ./node_modules/consumption-scanner/manifests/mui.json > inputs/product.json
SH
```

When two libraries export Button, look up the report label before searching the private site list. For example, if the old library is labeled `Button` and the new one is `CurrentButton`, a search for `Button` can return a perfectly valid list of old controls and miss Save. Check which label owns the native `button` rule.

Edit `inputs/product.json` with the system owner. Before adding another library to `packages`, set `package` on each entry that belongs to just one library, including starter entries. Otherwise adding a library for Banner can also give its Button credit. Check 10–15 exports, actual package names, override props and native replacement rules. Confirm library-specific styling escape hatches, such as ADS `UNSAFE_width` and `UNSAFE_height`, before deciding which props to include. Changing the prop list changes the measurement even on the same source. See **Exports and wrappers** below if components arrive through subpaths, compound members or styled wrappers.

Before relying on **Override-free**, compare the props beside the score with `overrideProps` in the saved mapping. Long lists refer you back to the mapping. Pick a system control with no meaningful finding and check its class names, spreads and library-specific styling props. For a layout change, try the narrowest supported width. Record any relevant styling outside the policy separately.

If `overrideProps` is empty or lists only `className`, record override coverage as unassessed. With any system sites, that policy always returns 100% override-free. To measure styling changes, agree on the props to check and run both revisions with the same manifest.

```sh
app=$(cat inputs/root.txt) && test -d "$app" &&
./node_modules/.bin/dsconsume inspect "$app" -m inputs/product.json --limit 100
```

Check resolved aliases, unused mappings and exclusions against source. If **Same export names in other modules** appears, use the examples to check competing libraries and local aliases. Increase `--limit` if groups are omitted. The names alone earn no credit. Decide which packages and exports belong with the system owner. Trace an example for each import path to its actual named or default export. Check the component label against the site row if available. Swapping two default paths can preserve totals and first examples while crediting the wrong controls. Check suggested imports separately. A working subpath does not establish that the package root exports the same component. If only subpaths are verified, set `"includePackageRoot": false` for that entry. Rerun the inventory after any edits. Save the exact settings, command, source revision and seed. Freeze `inputs/product.json` now. Any later mapping correction starts a separate trial.

## 3. Capture the baseline

**Optional tokens.** To include a representative JSON catalog with known modes, copy it to `inputs/catalog.json` before the baseline. Omit `tokens.source` from the manifest for this pilot. Both scans automatically use the catalog if present. Record `tokens.catalog.sha256` from the JSON report separately from the manifest hash. Check the actual provider, selector and active themes at the site. A matching name can render a different value. Keep token results separate. See `./node_modules/consumption-scanner/fixtures/shop.tokens.json` for the format.

If the report flags a local layout constant, open the use and the declaration. Check other callers before editing. A shared number might set both a row height and the scroll estimate. Changing either one alone can put the list out of alignment. Record the behavior you checked. These examples stay outside the token score.

For MUI, trace one `sx` color through its import and theme. For example, `borderColor: 'divider'` on a supported Box can match `palette.divider` even if Box is outside your component mapping. A local wrapper can hide that lookup. Check which component actually handles the prop and compare the rendered color in each mode. Use the same scanner build for both scans.

For a private list of counted sites, optionally add `--sites before/sites.json` to the baseline scan and `--sites after/sites.json` to the follow-up. Use fresh directories on a trusted local filesystem supporting hard links. The scanner attempts to restore prior reports on an installation failure with this option. An interruption, race or failed restore can leave missing or mixed outputs. Stop on error. Preserve current files and any `*.recovery-*` folders. Check `previous` and any `withdrawn` against your originals without overwriting other work. Rerun into fresh paths. Relative paths and component names are sensitive. Keep these lists out of feedback and version control.

Keep only `root.txt`, `seed.txt`, `product.json` and the optional `catalog.json` in `inputs/`. Use ordinary files without links. The baseline snapshots this folder and saves the mapped inventory alongside the report. The saved path can point to different source tomorrow. Preserve the exact source revision, local changes, configuration and exclusions separately. Keep a trusted private copy of the entire baseline before handing it off.

```sh
sh -eu <<'SH'
umask 077
tool=./node_modules/.bin/dsconsume
app=$(cat inputs/root.txt)
seed=$(cat inputs/seed.txt)
test -d "$app" && test -n "$seed" || { echo 'Check the saved root and seed.' >&2; exit 1; }
node -e 'const file = require("node:fs").readFileSync("inputs/product.json", "utf8")
if (JSON.parse(file).tokens?.source) throw Error("Use inputs/catalog.json and omit tokens.source")'
mkdir before
cp -R inputs before/
"$tool" inspect "$app" -m before/inputs/product.json --limit 100 > before/inventory.txt
if test -f before/inputs/catalog.json; then set -- --tokens before/inputs/catalog.json; fi
"$tool" scan "$app" -m before/inputs/product.json "$@" --depth 1 --limit 5 \
  --seed="$seed" -o before/usage.json --review before/review.html
SH
```

Record time to the first result and the first result you can trust. A successful command can include parse failures. If there are no eligible files or no mapped sites, record the missing coverage and check the root and mapping. If fewer than **95% of eligible source files** parsed, investigate before using the scores. Use the file counts or the unrounded JSON rate. A parse label of `<95%` falls short even when ordinary rounding would give 95%. Check stylesheet coverage separately for token decisions. Record excluded or undiscovered files separately.

**Check the baseline even if no edit follows.** A sample of reported findings cannot reveal sites the scanner missed. Open `before/review.html` and use the [pilot record](validation/PILOT-RECORD.md) to compare the files selected in step 2 with the frozen mapping. Keep the original expectations and explain any exclusions or corrections.

For a shared adapter that selects between library implementations, compare its branches and the actual caller props before deciding a migration is complete. Both rates and the standard report can stay unchanged when a caller selects a different branch or forwards styling. With multiple mapped packages, record package-specific component counts and the effective implementation and styling for the control under review.

1. For each expected opening, look for the file, line, column, component and kind in `before/sites.json` if available. Trace the rows in those files back to source too. JSX columns start at one and count UTF-16 code units up to and including the opening `<`. A tab counts once. Check the local tag and its import. A lowercase export needs a capitalized local alias or a namespace in JSX. When prop severities differ, check each label against the full opening and any referenced styles. A null `findingNumber` is an unflagged system use. Check the override category against the source and `before/usage.json`.
2. Without the private list, verify individual findings in the JSON. Record a missing override finding separately. The scanner may have counted the site without flagging it, so mark its location unresolved. Matching counts cannot prove which sites counted. Keep missing files and parse failures separate.
3. Record missing and extra sites, including any wrong component or kind. Equal totals can conceal one of each. Investigate a wrong denominator before relying on the score. Keep this check separate from the random draw.

## 4. Check accuracy and save evidence before changing code

An independent check requires a human who did not build the scanner and works without AI assistance. Keep assisted, author and automated trials separate. Selecting any of these roles rules out an independent label. Saving or closing the feedback dialog locks that role for this review. Each reviewer starts with a blank copy.

1. Select **Component sample**. Check each opening tag, binding, location, props and severity against the original source and manifest. For each position record both accuracy and action. Use **Private note** for source checks, unsafe suggestions or exceptions. A correct finding can justify keeping the code.
2. Native tags require a matching replacement rule. On system sites, use the highest severity among explicit nonempty listed props. Recognizable literal colors or sizes are high, other styling values such as theme references are medium and `className` alone is low. Only high and medium lower the override-free score.
3. Complete all 50 positions in order. The floor is **45 correct out of 50**. Unsure stays in the denominator. With fewer than 50, inspect all available items and mark the check incomplete. A short draw still allows you to evaluate setup and usefulness. If **Component sample** is absent, confirm the component finding count in the JSON and record it. Never reroll, substitute items or fill the draw with token findings. Check native, meaningful and class-only results separately. Compare the drawn and reported counts. “0 of 4 drawn” means the draw missed all four reported findings in that group. Finish the original draw first. Use **Optional checks outside the sample** for extra native or meaningful findings, then **Back to component sample**. These answers count toward the full review only and are saved separately in the worksheet. The normal category lists also include sample items. Keep the first answers intact.
4. In **Export feedback**, choose the actual reviewer type, time, help and outcome. For **Time to first scan**, count elapsed time from the first build check through the first completed product scan, including practice and retries. Leave this survey item blank for times over 15 and under 16 minutes. In the private log, keep exact durations and include all preparation through the first result you trust. For the help choice, count product assistance only and keep practice help in the local record. Choose **Still investigating** for an unresolved decision. **Download JSON** saves aggregate feedback. Close the dialog. In **Private worksheet**, choose **Save private worksheet** to save individual answers, locations, notes and survey choices. Save both without edits between downloads. Keep each pair in a fresh private subdirectory of `before/`. Matching totals alone cannot prove the files belong together. Nothing is submitted.
5. Save progress before closing or reloading. **Before resuming, verify the source and settings against the original record.** Different source can produce the same report, sample and downloads. Restore can accept old answers even after a change in behavior. If anything differs or cannot be verified, keep the reviews separate. Otherwise open a fresh tab with the original `before/review.html` and use **Restore worksheet** with the private file. Aggregate feedback cannot restore answers. Resume starts with the first unfinished component, then tokens, then other work you started. “List complete” applies only to the selected list. Check the restored positions and compare group totals with the record. Keep updated saves under new names. If restore fails, preserve the refused file and try an earlier intact download. Record missing work. A successful restore cannot verify who supplied the answers.

### Optional check before restoring

If you saved `before/sites.json` with `--sites`, start in the original `scanner-trial` directory. Verify the product revision, local edits, configuration, installed build and saved `before/` against your trusted records first. Stop if you cannot verify them. Keep the folders private and stable throughout the check.

Run this whole block in a POSIX shell. It repeats the mapped inspection and scan in step 3. It compares inventory.txt, usage.json, review.html and sites.json byte for byte. If you changed the inspection limit or scan options, repeat those exact options here. Leave previous attempts intact. This command needs a fresh `recheck/` location.

```sh
sh -eu <<'SH'
umask 077
fail() { printf '%s\n' "$*" >&2; exit 1; }

test -d before && test ! -L before || fail 'Check the original before directory.'
for dir in inputs before/inputs; do
  test -d "$dir" && test ! -L "$dir" || fail "Check the input directory $dir."
  for file in "$dir"/* "$dir"/.[!.]* "$dir"/..?*; do
    test -e "$file" || test -L "$file" || continue
    case "$file" in
      "$dir"/root.txt|"$dir"/seed.txt|"$dir"/product.json|"$dir"/catalog.json)
        test -f "$file" && test ! -L "$file" || fail "Missing or linked input $file." ;;
      *) fail "Unexpected input $file." ;;
    esac
  done
  for file in root.txt seed.txt product.json; do
    test -f "$dir/$file" || fail "Missing input $dir/$file."
  done
done
diff -r inputs before/inputs >/dev/null || fail 'Trial inputs differ from the saved baseline.'
for file in usage.json review.html sites.json inventory.txt; do
  test -f "before/$file" && test ! -L "before/$file" ||
    fail "Missing or linked baseline file before/$file."
done

app=$(cat before/inputs/root.txt)
seed=$(cat before/inputs/seed.txt)
case "$app" in /*) ;; *) fail 'Use the saved absolute product path.' ;; esac
physical=$(CDPATH='' cd -P "$app" && pwd -P) || fail 'Cannot open the product root.'
test "$physical" = "$app" && test -n "$seed" || fail 'Check the product root and seed.'
tool=./node_modules/.bin/dsconsume
version=$("$tool" --version)
test "$version" = 0.3.0-rc.109 || fail 'Use the original scanner build.'

mkdir -m 700 recheck || fail 'Cannot create a fresh recheck directory. Preserve earlier files.'
set --
if test -f before/inputs/catalog.json; then set -- --tokens before/inputs/catalog.json; fi
"$tool" inspect "$app" -m before/inputs/product.json --limit 100 > recheck/inventory.txt
"$tool" scan "$app" -m before/inputs/product.json "$@" --depth 1 --limit 5 \
  --seed="$seed" -o recheck/usage.json --review recheck/review.html --sites recheck/sites.json
for file in usage.json review.html sites.json inventory.txt; do
  cmp "before/$file" "recheck/$file"
done
echo 'All four files match. Check the source record separately.'
SH
```

On any failure, stop and preserve both folders, including partial files. Keep reviews separate until you can explain the difference. An earlier successful comparison says nothing about the current source.

The site file links counted rows to the report and fingerprints parsed JS/TS paths and text. The inventory can reveal a package alias version beyond the examples in the review. It groups uses and shows limited examples, so a match can still hide a change. Matching all four files still cannot verify ignored or failed files, CSS, dependencies, configuration, authorship or independent review. Keep those records separate.

## 5. Test a decision and follow up

Before replacing a control or removing a style, use the **Behavior checks** at the end of this guide.

Trace a finding to a decision. For **Repeated styles**, check whether the declarations suggest a shared option or intentional layout. For repeated class names, follow the imports to their definitions. Many sites can share one rule, and identical names can refer to different rules. Record what changed relative to the usual process and elapsed time, even when nothing helped.

Before the follow-up, compare the installed scanner files and setup against the retained baseline. Record any checks you could not perform. A matching lockfile cannot verify installed dependency contents. Keep changed or unverified setups separate.

Only edit an authorized working copy. Document an exception if the code should stay. Before applying a change, record expected count differences and preserve the original source. Use the product’s normal UI and accessibility checks. Keep the scanner installation and exclusions unchanged. Return to the original `scanner-trial` directory. Verify the path in `before/inputs/root.txt` still points to the approved working copy. The command checks the inputs against the baseline and reads the saved root and seed.

```sh
sh -eu <<'SH'
umask 077
diff -r inputs before/inputs > /dev/null || { echo 'Trial inputs changed or missing.' >&2; exit 1; }
tool=./node_modules/.bin/dsconsume
app=$(cat before/inputs/root.txt)
seed=$(cat before/inputs/seed.txt)
test -d "$app" && test -n "$seed" || { echo 'Check the saved root and seed.' >&2; exit 1; }
mkdir after
printf '%s\n' "$app" > after/root.txt
"$tool" inspect "$app" -m before/inputs/product.json --limit 100 > after/inventory.txt
if test -f before/inputs/catalog.json; then set -- --tokens before/inputs/catalog.json; fi
"$tool" scan "$app" -m before/inputs/product.json "$@" --depth 1 --limit 5 \
  --seed="$seed" -o after/usage.json --review after/review.html
SH
```

If you saved a direct inventory, repeat the step 2 inventory block with `revision='after'` now. The private `after/root.txt` records the path used in step 5. Keep it with the report.

If you saved site lists, check each preselected location against the rows and trace reported rows back to source. Compare both revisions even when the counts and hashes agree. A configuration change can move credit without changing the parsed source or report. If two libraries share a label, even the rows can match after a switch. Check package and TypeScript aliases at each selected caller on both revisions. Each row counts one mapped or native site. A null `findingNumber` means an unflagged system use.

Compare `before/usage.json` with `after/usage.json` by component, counts and source locations. Switching a caller to an unmapped export can leave adoption and the JSON unchanged. Compare **Outside the mapping · direct package imports** in `before/inventory.txt` and `after/inventory.txt`. Check **Local or blocked package paths** separately. A declared npm alias can point to a local implementation through project paths. A linked source project may have an unbuilt but declared public output. Check its actual compiler root, output, inclusion and package exports. A supported source-to-output match can identify the source alias without building the package; actual compiled behavior still requires confirmation. Lists show up to 100 groups each. If groups are omitted, use the same higher limit on both saved revisions with separate outputs. Check whether the old wrapper remains in scope. The same seed can draw different sites after an edit. Keep the original draw intact. Save any follow-up downloads under `after/`.

Before replacing an HTML control, check a working import in the same package. An npm alias can point the suggested name at a different library. Check the nearest `package.json`, the installed version and its exports even if the report gives no warning. For Save, try a click and press Enter in a form with two text fields. A one-field form can still submit on Enter when the button doesn’t work. If another library already owns the name, alias the approved import. For a choice control, keep native options under a native select or datalist. Check available choices, callback arguments, keyboard selection, validation, any parent requirement for a DOM ref and the submitted value before and after.

Compare verified and hardcoded counts alongside unresolved catalog references and other unverified names. For a ghost, inspect any same-stylesheet declaration and unresolved catalog alias targets. For unverified Sass references with examples in the scope warning, trace the first written declaration, scope and any subsequent assignments. The warning is in the terminal and offline review. A migration at a local Sass or CSS custom property declaration can leave every measured count unchanged. Test the compiled value at the usage sites, including representative root font sizes when units change. A local variable may be intentional, and an incomplete catalog may omit the palette imported by the actual theme. Check the effective cascade, theme and fallback for CSS or the compiled value for Sass before recommending a replacement. Review any written JSX paint-attribute warning separately from token counts. Check which native property or renderer receives the prop. Static SVG/image exports or a non-browser renderer may require a literal even when the browser can resolve a theme variable. The terminal and offline review flag the unverified references outside the token score. Check catalog coverage even when the measured rate is above 0%. Before trying a theme suggestion, check the local theme binding and verify the actual token path or spacing function. Check the terminal or review for excluded shared style values and trace how each caller uses them. The JSON omits this warning. A typo replacing a literal can raise token usage without adding a match. A token rename can leave usage unchanged while its effective value changes in a theme. If the catalog changes with the source, preserve both catalog hashes and compare both revisions against each catalog. Reconcile reference locations and unresolved counts; check the actual color, priority and contrast in each relevant theme. For a 0% token result, check a known reference against the catalog and utility mappings first. If you revise the mapping, rerun both scans.

For a button with a `form` prop, check the form ID and the rendered button’s form owner. A visible Save action may click a hidden submitter through a ref. Verify that the ref reaches the button and the intended form submits once. Test the invalid case too.

**Match the action across revisions.** Use the file, line and column to open each control in its own revision. A finding number or location can stay the same when two forms trade places. Check the enclosing form, handler and caller. For a dialog, trace who opens and closes it, including ref calls. Test focus, naming and background interaction, then compare dismissal with successful completion.

If an inline spread names a styling prop, check the final value in the app. Moving a direct style into a spread can clear a finding while the appearance stays the same.

**Verify the migration in source.** A higher score or a missing finding is inconclusive. New system sites can raise adoption while native controls remain. Trace each original control to its replacement or removal. Check changed imports, exclusions and parse errors. Review any counted path warnings, including exact `dev` directories, against the shipped source scope. If you lose the trail, record it as unresolved. One shared JSX site can serve many callers. With native equivalents remaining, consolidating repeated mapped component sites can lower adoption while expanding reuse. Trace forwarded props to the final element. Check pointer and keyboard behavior separately at representative callers. For a local styled wrapper, use the tagged-template or Emotion object-style diagnostic to trace its original base and linked callers. Open the complete definition and verify the actual renderer, custom styles, forwarding options and any caller-level `as` prop. For a local styled native wrapper, trace the original base and all known callers. A listed-package styled-base note can disappear when the base changes to a styled native element; neither wrapper contributes directly to adoption. Verify the actual element, default form type, disabled state, events and keyboard activation. Where the destination design system is a source-only alias rather than a package export, record it outside the package score and verify its implementation and callers separately. For an anchor without a destination or with a delegated ancestor click action, verify its intended role, focus order, ancestor handler and navigation before selecting a replacement. For a checkbox inside a clickable row, check whether state is owned by the control callback or the ancestor click handler. Confirm how keyboard activation propagates, and verify one pointer or keyboard action updates state exactly once and submits each selected ID only once. For a native input, verify the forwarded ref, type, control state, autocomplete defaults, focus, event arguments and submitted value. For a button in or associated with a form, check its effective `type`, which control Enter activates, and whether click or reset triggers submission. If a disabled control becomes `aria-disabled`, verify the action guard and keyboard focus together. For a field, check the callback arguments, focus and label after typing. Verify the accessible name and activation from the rendered labelable control, including an explicit htmlFor/id pair, implicit wrapping or aria-labelledby. Confirm that ids and ARIA reach the interactive trigger through wrappers and compound roots. Where a wrapper forwards remote search, pagination, loading or change events, test a query for an option absent from the current page as well as a locally available option. Preserve those callbacks and the clear-value contract. A runtime style may carry drag geometry or transitions; verify the movement before replacing a transform or transition with a static style or token. If a style disappears, check unlisted props and classes for the same value. Keep behavior unverified if the UI is unavailable. For a token change, check the intended file and property on both revisions. A gain elsewhere can leave your target unchanged. Use the full JSON to trace a replaced literal from `tokens.findings` to `tokens.references`. Compare the target and a nearby control at rest and in focus, including a theme switch and return. For CSS variables, test an override at the defining selector and a root-level control; a component-scoped definition can take precedence. Verify behavior when the variable or its dependency is unavailable. A changed provider can affect the UI even with identical JSX.

**Check composition.** When the inventory or review flags a written true `asChild` prop, inspect its direct child and any later spread. A mapped parent and child may compose one rendered control. Verify the component contract and child ref, handlers, accessible name and keyboard behavior before treating a native child as a separate migration candidate.

**For a list row**, check whether a new JSX tag replaces a slot the library already supplied. Compare the text props before and after. Try long and short labels at narrow and wide widths. Check whether the status is visible, the next row stays clear and each row selects the intended item.

Record actual action, remaining risks and any time saved. At the next ordinary code change, record whether the team chose to rerun without prompting. A requested comparison or a higher percentage alone cannot establish repeat value. Retain or dispose of all files, including downloads, under the team’s policies. Sharing requires separate authorization.

## Checks for your setup

### Multiple libraries

Use the same scanner build for both scans. For example, picking up both branches of a CSS `light-dark()` value can change token coverage even when the code stays the same.

Keep the approved package and export list fixed across revisions. Adding a second library can raise adoption with no migration. To measure a switch between libraries, give each package its own label for the export before the first scan. With a shared label, even the same counted location can hide a change of library. Check the import, dependency declarations including local `file:` and `link:` targets, and any compiler path redirects. Verify the actual package when its metadata is unavailable within the scan root. Two declared dependency names can target different specs of the same canonical package. Compare the direct written dependency-name counts and actual installed versions separately from the package-wide score.

A manifest listing only an npm alias cannot isolate its version. Use manifest-based inspection to check private `#` aliases alongside the package's declared target. A reporting label may differ from both the export and the local name.

### Exclusions and generated entries

The scanner honors an existing `.dsconsumeignore` at the root. A production directory can have a conventional test name such as `e2e`. Verify its actual purpose and exact root-relative path before counting. For each approved exception, add `--include-default-dir <path>` to **every** direct `inspect --package` command in step 2, including saved inventories on both revisions. For example, add `--include-default-dir src/e2e` after the limit. Before mapped inspection, put the same paths in `includeDefaultDirectories` in `inputs/product.json`. Only commands using that manifest inherit those settings. This deliberate inclusion retains ordinary ignore, filename and system package exclusions. Keep the effective paths fixed for every comparison. An included path changes the effective manifest fingerprint.

If the shared library has generated runtime entries from a non-TypeScript build, verify its real source entry, output path and package export conditions before using the optional `workspaceSourceEntries` correspondence [documented in the README](README.md). Mapped inspection and report scope identify this policy. Keep it fixed across comparisons and treat its relative paths as sensitive. A match verifies a source-resolution correspondence supplied by the mapping owner. Test the real build and component contract before acting on findings.

### Exports and wrappers

Use exact `subpaths` for default imports and `namedSubpaths` for named exports. Both lists add to the package-root mapping by default. Set `"includePackageRoot": false` to count only those exact subpaths, and include at least one. Distinct labels can map disjoint entry points with the same export name when their public contracts are verified. Keep equivalent compound member routes under a shared label when they may expose the same mutable object. Check whether same-name exports from versioned entry points have compatible props and behavior before assigning a shared label.

For compound structures, list exact public member paths such as `Breadcrumbs.Item` separately when the policy includes them. Check their root binding, API and source before counting. Review any withheld compound paths. Use the possible root reference examples in mapped inspection or the scope details to trace the member back to the relevant source. Check the actual library contract before changing the mapping. Review the count of system sites without a native replacement rule before interpreting adoption.

When mapped inspection shows styled-components or Emotion styled-base definitions, review their source and linked caller examples before proposing replacements. Include the approved local factory-alias source when it is part of the product. Confirm the styling, forwarded behavior and affected callers. The inventory is a static subset outside the score and its relative paths should stay private. Keep each JSON key and command option unique. Map only plausible replacements. See `./node_modules/consumption-scanner/README.md` for examples.

For a missing compound component, check the withheld group before editing the manifest. A tag can appear both there and among uncounted direct imports. Follow the root through aliases, template tags and React elements that retain it in `element.type`. A helper that returns JSX can expose the same reference when someone calls it directly. Confirm which component actually runs. If a local tag chooses between two components, check both branches in the app. The scanner leaves that choice unscored.

To locate each excluded compound opening from the trial folder, run this in a private terminal. This reads the baseline path. For a follow-up, read `after/root.txt` instead and verify the revision first. Repeat any directory flags from the mapped inspection. The JSON includes sensitive relative paths. Keep it outside feedback and shared logs.

```sh
app=$(cat inputs/root.txt) && test -d "$app" &&
./node_modules/.bin/dsconsume inspect "$app" -m inputs/product.json --withheld
```

Trace the mapped label and reason at each location. Check the named props, empty values and any spread against the actual control. Record possible omissions separately. The list covers only withheld compound paths, and its rows do not count toward either rate. Verify the revision and mapping even when the parsed-source hash matches the counted list.

Before replacing a native control, check the importing file's project paths and baseUrl. Trace any redirect through to the actual export. For a Save button, confirm the replacement still submits by click and keyboard. For style fallbacks, try the configured value, zero and a missing value before removing a literal default.

### Behavior checks

For high and medium overrides, check what the style does before replacing it. Try the proposed component API or theme option at the smallest supported width and in relevant states such as focus, selection and error. For a label that scales with its container, test a long value at the narrow width. Keep the style if you cannot verify an equivalent. A higher override-free score alone cannot establish that the edit worked. Check whether native candidates already use the system's HTML and CSS patterns. Decide whether the policy requires a React component.

For a stateful native button, verify current, pressed, expanded, popup or selection semantics and any controlled-element relationship. Check the actual API, accessible name, visible state and keyboard/focus behavior. Record a system gap or intentional native exception when a replacement cannot preserve these. Review a table and its rows and cells together, preserving structure and behavior before proposing a replacement. A native input directly inside a written `label` now receives a label-ownership check. If the system component supplies a label, use the supported API and preserve its name, activation, disabled state, change callback and submitted value. Inspect indirect or separate labels too.

For a standalone label, confirm the component can operate in the actual form context, including any required provider, field name and rendered control id. When an input has a written `defaultChecked` prop, test the effective default state and form reset. Toggle the control before resetting, then check the visible mark, native checked state, validation and submitted value. Record a system gap or retain the native input if its behavior cannot be preserved.

When replacing a numeric input, test numeric and string initial values, empty or invalid values, step size, bounds, blur and the actual submitted value. Check pointer steppers and keyboard actions separately. Verify the name and label target in the rendered control.

For a form-library migration, use synthetic input to check which values are submitted when conditional fields unmount, how blur and Enter commit edits, and whether an unrelated concurrent setting survives. Verify the actual callback payload before marking a migration successful.
