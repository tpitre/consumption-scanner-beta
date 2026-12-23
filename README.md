# Consumption Scanner

Measure design system adoption in your React product. Consumption Scanner finds where your code uses the shared component library, where matching native HTML controls remain, and where component styles are overridden. Each finding points to the source so the product and design system teams can decide what to investigate. Save an approved baseline to see newly observed findings after a change. Teams can run that check before a commit or on a schedule.

[See the interactive example and trailer](https://consumption-scanner-demo.southleft-llc.workers.dev/) · [Try the scanner](#try-the-bundled-example) · [Check changes over time](#check-changes-over-time) · [Give feedback](#give-feedback)

**Guided beta · 0.3.0-rc.110 · MIT**

The guided beta is available from GitHub today. npm registry publication is pending. The commit-pinned GitHub installation below has been tested, including the demo and optional pre-commit check.

The scanner reads JSX and TSX locally. It requires a component mapping and supports an optional token catalog. The adoption count covers matching written JSX sites, and a shared component can appear on many screens. Check the actual product behavior before treating a finding as a migration or a library gap. Independent accuracy and organizational value checks remain open.

## Try the bundled example

You need Node.js 20.19 or newer and npm. The demo creates a new `consumption-scanner-demo-*` folder wherever you run it. Open the `review.html` path printed in your terminal. Each run creates its own folder.

### Try the current GitHub beta

You need Git, Node.js 20.19 or newer and npm. Run this from a private scratch location outside a product checkout or npm project. Use a different folder name if the trial already exists.

```sh
mkdir consumption-scanner-trial &&
cd consumption-scanner-trial &&
npm install --save-exact "git+https://github.com/tpitre/consumption-scanner-beta.git#ddecbcbe9116c273ec38a26a09dd42b3c14d9118" &&
npm exec -- dsconsume demo
```

npm installs and builds the reviewed public source. Stay in the trial folder to use `npm exec -- dsconsume` for the other scanner commands. Open the printed `review.html` path in your browser.

### One command after npm registry publication

Run this in a private scratch folder outside your product checkout. The command requires the npm `beta` tag to be available.

```sh
npx consumption-scanner@beta demo
```

The command pinned to this version is `npx consumption-scanner@0.3.0-rc.110 demo`. A tag can change, so pin a version when comparing reports. npm may contact the registry to obtain the package and dependencies. The scanner itself runs locally. The source checkout uses a lockfile for dependency replay. Registry installs pin the scanner and its direct dependencies, but npm can resolve different transitive versions.

For a local rehearsal, use a separately verified prebuilt `.tgz` in place of the registry package.

```sh
npm exec --package="/absolute/path/to/consumption-scanner-0.3.0-rc.110.tgz" -- dsconsume demo
```

The fictional operations product has **24 of 32 mapped JSX sites (75%)** using the library. In the report, open **Native alternatives** to see eight replacement candidates, **Meaningful overrides** to review four custom-styled sites, and **Repeated style groups** to inspect the three Buttons with the same width override. The source is copied into `source/` beside the report. Check the native button's type, handlers and disabled behavior, or ask the library team whether the repeated width reflects a missing option. The example is source-only and has no runnable product or real organization data. It also includes `manifest.json` and `report.json`.

To work with your own product, start with [Scan a product](#scan-a-product). For a supervised pilot, follow [PILOT.md](PILOT.md).

### From source

The Git checkout and existing archive examples below use the smaller shop fixture. You need Git, Node.js 20.19 or newer, npm and a POSIX shell. The candidate has been tested on macOS with Node 20 and 22; native Windows setup is unverified. Clone the scanner into a folder outside your product repository. The dependency installation can contact the npm registry.

### From a scanner checkout

**1. Clone and build**

```sh
git clone https://github.com/tpitre/consumption-scanner-beta.git &&
CDPATH= cd -P ./consumption-scanner-beta &&
npm ci
```

`npm ci` installs the locked dependencies and builds the CLI. For an existing checkout with its dependencies installed, use `npm run build` after source changes. Run `node dist/cli.js demo` to try the same operations-product example locally.

**2. Scan the sample shop**

Run this from the scanner checkout. Use a new folder name throughout the example if `reports` already exists.

```sh
node dist/cli.js --version &&
mkdir -m 700 reports &&
node dist/cli.js scan fixtures/shop -m fixtures/acme.json -o reports/example.json --review reports/example.html
```

**3. Open the report**

Open `reports/example.html` in your browser. The shop has **4 of 6 matching JSX sites (66.67%)** using the library; 2 of the 4 library sites (50%) are free of meaningful overrides. All four eligible files parse. The report gives you the file, line, source snippet and suggested action.

Check a finding against [Checkout.tsx](fixtures/shop/src/cart/Checkout.tsx) or [Cart.jsx](fixtures/shop/src/Cart.jsx). For example, a local Button with the wrong binding can raise adoption from 4/6 to 4/5 and still fail to add a library use. Verify the import and the behavior before changing the control.

To see the difference between a direct import inventory and a mapped inspection, try these read-only commands. Direct inspection sees two package uses; the manifest resolves four library sites and two native alternatives.

```sh
node dist/cli.js inspect fixtures/shop --package @acme/ds &&
node dist/cli.js inspect fixtures/shop -m fixtures/acme.json
```

### From a local archive

To make a local archive from a built checkout, run `npm pack --ignore-scripts` at its root. To try that file or an approved copy, set `archive` to its absolute path and start in a fresh, trusted folder outside the product. Before installation, compare the archive SHA-256 with a separately trusted copy. Stop on a mismatch. Check the installed scanner files against that archive before running anything. A version number alone cannot verify the files. Skip setup if you already have a verified installation.

```sh
archive='/absolute/path/to/consumption-scanner-0.3.0-rc.110.tgz'
(umask 077 && mkdir scanner-trial) &&
CDPATH= cd -P ./scanner-trial &&
printf '%s\n' '{"name":"scanner-trial","private":true}' > package.json &&
npm install --ignore-scripts --no-audit --no-fund "$archive"
```

After verifying the build, run this from the directory containing `node_modules`. The example reads its own mapping. Open `practice/example.html` and check the counts above. Both examples stop if their output folder already exists. Keep prior files and choose a new folder name throughout the block to try again. For a supervised pilot, follow [PILOT.md](PILOT.md) from the start instead.

```sh
tool=./node_modules/.bin/dsconsume &&
kit=./node_modules/consumption-scanner &&
shop="$kit/fixtures/shop" &&
"$tool" --version &&
mkdir -m 700 practice &&
"$tool" inspect "$shop" --package @acme/ds &&
"$tool" inspect "$shop" -m "$kit/fixtures/acme.json" &&
"$tool" scan "$shop" -m "$kit/fixtures/acme.json" -o practice/example.json --review practice/example.html
```

## Check changes over time

Once you've reviewed your first scan, keep an approved baseline. A later check reports new native alternatives, meaningful overrides, class-only and optional token findings, changes in counted JSX locations, and differences in scope. Existing findings stay in the baseline until your team chooses to review and replace it.

### Install once in the product repository

For a team adopting the npm beta, install a specific version as a development dependency. This command requires the beta package to be published.

```sh
npm install --save-dev --save-exact consumption-scanner@0.3.0-rc.110
```

While the npm registry release is pending, use this tested source installation at your product repository root instead.

```sh
npm install --save-dev --save-exact "git+https://github.com/tpitre/consumption-scanner-beta.git#ddecbcbe9116c273ec38a26a09dd42b3c14d9118"
```

For a local rehearsal, substitute the path to the verified prebuilt archive. Keep the installed dependency and lockfile consistent across developers and CI. The checker needs Node.js 20.19 or newer. The optional staged workflow also needs Git.

### Capture the approved baseline

At the product repository root, save your reviewed component mapping as `design-system.json`. The staged workflow reads this mapping from the Git index, so commit it along with any `.dsconsumeignore` and token catalog the team uses. Use the same scope and settings for the approved snapshot and future checks. For a working-tree scan you can still keep mappings outside the repository.

From an approved clean revision, create a new private baseline outside the repository. Choose a trusted parent directory and a new filename. Keep the baseline with the approved revision and the exact scanner version.

```sh
export DSCONSUME_BASELINE='/absolute/private/path/baseline.json'
npm exec -- dsconsume baseline . -m design-system.json \
  --out "$DSCONSUME_BASELINE" --staged
```

The baseline contains the full usage report, source snippets, relative file paths, and counted locations. Keep it out of version control, public CI logs or shared feedback. The command refuses an existing destination and requires complete parse coverage. Baseline files are versioned and checked for internal consistency. Their contents and hashes do not authenticate who captured them.

### Check the next update

Add a script to your existing `package.json` scripts object. Keep other scripts intact.

```json
{
  "ds:check": "dsconsume check . -m design-system.json"
}
```

For a manually triggered check, clean CI checkout or a scheduled job, run the script against the current source. To inspect just the Git index that a commit will use, pass `--staged` instead. The check uses the same scanner version, mapping, token catalog, grouping depth and exclusion policy as the baseline.

```sh
npm run ds:check -- --baseline "$DSCONSUME_BASELINE"
npm run ds:check -- --baseline "$DSCONSUME_BASELINE" --staged
```

Look at the newly observed findings and their source locations. For example, if a developer replaces a shared Button with a native `<button>`, the next report can show the native alternative even when other changes leave the overall adoption rate flat. Review the behavior and ask whether the product should change or the library needs a new option. A check does not edit source, change the baseline, or install a hook.

**Optional pre-commit hook.** Your organization decides whether and where to run this. Add the following POSIX shell block to your existing hook or hook manager, preferably after its other checks. Configure `DSCONSUME_BASELINE` locally or through your team's private environment. This block reports even an unavailable scanner check without making the commit fail, and leaves existing hook policies in your control.

```sh
if [ -n "${DSCONSUME_BASELINE:-}" ]; then
  npm run ds:check -- --baseline "$DSCONSUME_BASELINE" --staged ||
    printf '%s\n' 'Consumption Scanner check unavailable; continuing.' >&2
else
  printf '%s\n' 'Consumption Scanner baseline not configured; continuing.' >&2
fi
```

`--staged` reads the full indexed tree of the Git repository, including staged configuration and the alternate index used for partial commits. It creates and removes a private temporary copy using Git blob data. It does not run checkout filters or change the worktree, actual index, Git objects or hook configuration. Untracked and unstaged source is excluded. Use the repository root with a tracked mapping and, if applicable, a tracked catalog. Tracked symlinks, submodules, split or unmerged indexes and unsupported or oversized snapshot inputs refuse the check. The full tree copy and scan can take time on large repositories. CI against a clean revision is also a good place for the check. Native Windows integration is unverified.

For automation that needs every comparison row, add `--json`. With an npm script, use `npm run --silent ds:check -- --baseline "$DSCONSUME_BASELINE" --json`. Protect the output like other scanner reports. `--limit 0` hides the terminal list of new observations. A valid check returns exit 0 for findings, incompatible inputs and incomplete coverage, and labels the result as `compared`, `incompatible` or `incomplete`. Input and execution failures return nonzero. CI must inspect the result status before interpreting comparisons. There is no threshold or blocking policy in this beta.

**How comparison works.** A component finding is matched by its file, reported tag and component, type, severity, override props and recorded snippet. Token findings are matched by their file, evidence and classification. Exact coordinates match first. Remaining identical evidence can match at different coordinates, preserving duplicate occurrences. A renamed file, edited snippet or changed classification may create an added and a no-longer-matched observation. Similar-looking controls can still swap behavior without changing this evidence. The counted-site comparison independently checks file, line, column, component and native/library classification, which can change through formatting alone. A score change, a removed finding or equal source counts never prove a migration or compliance. Inspect the actual source, including caller paths and excluded uses. The JSON also reports eligible source file changes, discovered stylesheet changes and unlisted direct package counts. These diagnostics are static source measurements, so check imports, configuration and actual UI behavior separately.

Keep the mapping, token catalog, `.dsconsumeignore` and scanner version fixed. Changed policy or incomplete coverage prevents a comparison. Capture a new baseline into a new file only when the team deliberately approves a new reference revision. Use the current scanner to recapture the earlier approved revision when upgrading the tool. The check cannot establish that the baseline is authentic or that the scan includes every shipped interface.

## Give feedback

If you try the scanner, we'd like to know what happened. Even a setup problem or a finding you couldn't use helps.

- [Report a scanner bug or incorrect finding](https://github.com/tpitre/consumption-scanner-beta/issues/new?template=01-scanner-bug.yml). Include your scanner version, Node version, expected behavior and a small **synthetic** example that reproduces the problem.
- [Tell us about your beta experience](https://github.com/tpitre/consumption-scanner-beta/issues/new?template=02-beta-experience.yml). Tell us whether you got a report, what decision you were trying to make, what helped or slowed you down, and whether you would use it again.

In a report, you can mark a finding as correct or incorrect, choose an action (such as **Raise a system gap**), and record a private note. Use **Private worksheet** to save your work locally. **Export feedback** downloads aggregate counts and survey answers. Both files stay on your machine until you choose to share them. A feedback issue can describe your experience in your own words; you do not need to attach either file.

Keep product source, relative paths, proprietary mappings, reports, private worksheets, credentials and identifying customer or organization details out of public issues. If you need to demonstrate a bug, reproduce it with a minimal fictional component library and source file. The bundled shop is a starting point.

For an authorized, supervised product evaluation, follow the [guided pilot](PILOT.md), including the source-first checks, timing record and outcome. Report your actual reviewer role and assistance accurately.

## Scan a product

Start with a component you want to investigate. For example, the following manifest identifies the approved Button export from a fictional design system and declares native buttons as possible replacement candidates. Save your reviewed mapping as `product.json` outside the product checkout. Replace the example package and export with your own.

```json
{
  "version": "product-review-1",
  "packages": ["@team/ui"],
  "overrideProps": ["style", "sx", "css", "className"],
  "components": [
    { "name": "Button", "export": "Button", "replaces": ["button"] }
  ]
}
```

This mapping deliberately measures Button only. To measure more components, check their exports and native counterparts with the library owner. See [Define what counts](#define-what-counts) for subpaths, aliases, multiple packages and more detailed policies.

1. Choose the revision, scope and seed before scoring. Pick some files and count likely uses and exceptions by hand first. Include the workspace root if your aliases, re-exports or package metadata live there.
2. From the checkout use `node dist/cli.js`, or from the runner use `./node_modules/.bin/dsconsume`. Run `inspect` with the approved directory and **one** of `--package @team/ui` for direct imports or `-m product.json` for a resolved mapping. Inspection writes no report, skips tokens and accepts `--limit` to cap each list. Repeat `--package` for each library. A short list can hide less frequent exports, and direct inventory can miss local barrels.
3. Use your own **separate** product manifest, or start from the [15-component MUI example](manifests/mui.json). Before adding a second library, set `package` on each starter component meant for just one library. Otherwise a same-name export in either library counts. Confirm exports, subpaths and native replacements with the owner. Repeat the mapped inspection, checking unused components and unlisted imports. **Same export names in other modules** lists uncounted direct named imports and namespace members. A matching name can indicate a second library, a local alias or an unrelated component. Check the example and import before changing policy. Increase `--limit` to see omitted groups. Freeze the manifest for comparisons.

   **Check each import path.** A component can earn credit through `import Save from "@team/ui/Button"` even if its named export at `@team/ui` is misspelled in the manifest. Check both routes against the library before following a suggestion. A default import can compile even if it points to the wrong component. Follow it to its definition and test the control. Use `subpaths` for default imports and `namedSubpaths` for named ones. Set `"includePackageRoot": false` if only subpaths should count.
4. Use the reviewed `product.json` in your scanner checkout or a private runner folder. The commands below assume the scanner checkout and a sibling product directory. Replace the product path and mapping path with your approved locations. For a local archive installation, substitute `./node_modules/.bin/dsconsume` for `node dist/cli.js`. With the npm beta, you can use `npm exec --package=consumption-scanner@beta -- dsconsume` in place of either prefix. Pin the exact scanner version for repeat measurements. Stop on any error.

```sh
node dist/cli.js inspect "../my-product" -m product.json --limit 100
```

Check the inventory against the files you chose. If the imports match your expectations, scan the same root with the same mapping. Add `--sites before/sites.json` to the scan if you need a private list of counted locations. Open `before/review.html` after a successful run.

```sh
mkdir -m 700 before &&
node dist/cli.js scan "../my-product" -m product.json --depth 1 --seed first-review-01 \
  -o before/usage.json --review before/review.html
```

Use a fresh directory such as `after/` for the next revision. Keep the scanner version, mapping, catalog, exclusions, depth and seed fixed and compare the counts as well as the rates. Reports, terminal output and private worksheets can contain paths, code or notes. Keep them outside the product and private. Do not commit them.

| Argument | Behavior |
| --- | --- |
| `demo` | Creates a fresh directory with a fictional product, its mapping and an offline report. No product input or flags required. |
| `baseline [directory]` | Captures a new private reference file. Requires `-m` and a new `-o` JSON file. |
| `check [directory]` | Report-only comparison against `--baseline`. Writes no files. |
| `--staged` | Optional full Git index snapshot, for `baseline` and `check` at the repository root. |
| `--json` | Full comparison JSON on stdout, for `check`. |
| `--baseline <file>` | Private saved reference, required with `check`. |
| `scan [directory]` | Defaults to the current directory. Use the repo root to include workspace aliases and re-exports. |
| `-m, --manifest <file>` | Required JSON manifest. |
| `--include-default-dir <path>` | Optional exact production directory normally skipped by its name. Scan-root relative, repeatable on `inspect`, `scan`, `baseline` and `check`. Replaces `includeDefaultDirectories` in a manifest. |
| `--tokens <file>` | Optional token catalog. Enables the token report and overrides `tokens.source`. |
| `-o, --out <file>` | Scan JSON defaults to `dsconsume-report.json` and can replace prior scanner reports. A baseline requires an explicit new path. |
| `--sites <file.json>` | Optional private list of every counted component site. Requires `scan`, a nonempty component mapping and a new file. |
| `--withheld` | With `inspect -m`, print all withheld compound openings as private JSON instead of the grouped inventory. Omit `--limit`. |
| `--review <file.html>` | Optional self-contained review. Inspect the score scope, filter findings and record accuracy and usefulness separately. |
| `--seed <text>` | Requires `--review`. Sample seed for the review, default `dsconsume-01`. Fix it before the first scan. |
| `--depth <n>` | Group by the first n directory segments, n ≥ 1. Default 2. Use 1 for top-level totals. |
| `--limit <n>` | Use a nonnegative integer. Print up to 20 findings by default, ordered high, raw, medium, low for component-only scans. Token scans show exact matches first. Zero hides the list. JSON always includes all findings. |

Supply each option once except `--include-default-dir`. Short and long forms count as the same option. Use unique keys within each JSON object in the manifest and active JSON catalog. Also avoid defining the same token path twice, such as `"space.sm"` alongside `"sm"` inside `"space"`. These conflicts stop the command before it writes reports. A single `--tokens` still overrides `tokens.source`.

Option paths resolve from the working directory except `--include-default-dir`, which uses the scan root. Omit the scan root to use the current directory. An empty path is an error. End file paths with the filename. A normal `../` is fine for input and output paths, but the CLI refuses to step back out of a directory link, missing directory or file. For example, `link/../app` can point to two different trees depending on when the link is followed. Use the direct path to the intended folder. Check links before running and keep them stable throughout the scan.

Choose distinct output paths without nesting one under another or reuse prior scanner reports of the same type. Existing blank files, unrelated content and final output symlinks are refused. Parent directories can resolve through links. Use a trusted output folder outside the product. Findings and partially parsed source return exit code 0. Invalid input, inaccessible scan roots or an unwritable report produce a nonzero exit.

### Read the scope before the score

Scan both revisions with the same build. If a component disappears, check its import and the code your compiler emits. Earlier builds could miss uses in default parameters or files with JSDoc types.

Open **Component counts** below the scores. It lists every label in the manifest, including labels with zero matches. System and native counts cover the scanned source. The finding list only shows sites flagged for review.

For example, a menu can move from a deprecated import to the package root while every tag still says `Dropdown`. Give the two paths different labels before scanning both revisions. With a shared label, the count can stay flat. Run `inspect --package` on both revisions and raise `--limit` until all relevant groups are visible. Then check who imports the menu and try its actions in the app.

The terminal and local review show how many written JSX sites enter adoption. A shared wrapper counts at its implementation. A loop counts once per tag in the source. With native equivalents remaining, consolidating duplicated mapped sites into a shared component can lower adoption while expanding actual reuse. Unlisted components and unmatched native elements are excluded. For example, 100% adoption on 88 eligible sites can coexist with 182 unlisted uses of the same package. The scope check surfaces direct imports from listed packages outside the score, dynamic or competing selectors, and repeated export names from other modules. Same-name hints cover named and namespace imports from non-relative paths. They never confer credit. Check the system boundary with its owner. The scope summary also shows how many counted system sites have no native replacement rule. These sites contribute to adoption and have no configured native counterpart. Review the component mapping and its alternatives before using the rate as a migration measure.

Mapped inspection and the terminal/offline review also flag direct `styled(Button)` tagged templates from `styled-components` and `@emotion/styled`, plus direct Emotion object or callback calls such as `const Wrapped = styled(Button)({ padding: 4 })`, with a statically linked listed-package base. The object-style diagnostic accepts written objects or callbacks, including a plain options object with supported `label`, `target` or `shouldForwardProp` values. Include any local module that forwards the factory in the approved source scope so its binding can be verified. They show definitions, how many definitions have explicitly mapped base paths, and a conservative subset of written JSX callers linked through static bindings. These sites remain outside the scores. A style wrapper can add behavior or intentionally change presentation, so check its definition, callers, forwarded props, theme and accessibility before recommending a change. Inspect examples include relative source locations and may be sensitive in private projects.

**Check composition with `asChild`.** Mapped inspection and report scope identify written true `asChild` props on resolved system JSX sites, with direct child examples and possible later spreads. In libraries that delegate to the child, several written JSX openings can compose one rendered element. A native finding for a single direct child includes a separate composition check when the parent is mapped and the written boolean remains established. Verify the library version, child ref, handlers and rendered semantics before proposing another component. Dynamic or indirect children and prop spreads can obscure the effective behavior. The score measures written JSX sites.

**A caller can migrate while mapped adoption stays flat.** If you switch a caller to an unmapped package export and leave the old wrapper in the scan, the mapped sites and report JSON can stay identical. The terminal and HTML show excluded direct JSX uses via listed package paths. Repeat the mapped inspection in [step 4](#scan-a-product) with each product root and the same manifest. Compare **Outside the mapping · direct package imports**. A package path alone does not establish which implementation ran.

A shared adapter may select a legacy or target implementation based on its caller props. The written mapped branches count separately. Changing the selected branch or forwarding a new style through the adapter can leave both rates and the standard report unchanged. Compare explicit package-specific component counts under a fixed manifest and trace the relevant caller props, branches and effective styling. When a manifest maps multiple libraries, mapped adoption combines their matched uses. Identifying the implementation rendered for each caller requires checking the branch.

**Check the import before you switch.** A suggestion names the library export when the mapping is clear. Find the local name in scope before editing JSX. An import alias or a nested declaration can change which component you use.

Say your app installs `@team/ui` as `payui`. In that app, `@team/ui` might be missing or point to a different library. Look at the nearest `package.json` and check a working import against the installed package and its exports. The scanner flags some npm alias conflicts inside the scan root. For a relative `file:` or `link:` dependency it also checks whether the directory names another package or its export map excludes the proposed entry. A file can exist inside the package while its import path is unavailable. In those cases it keeps the finding and asks you to verify the import. A local package can still forward the right component. Check the exact path your build uses.

A project can redirect a suggested import to a local preview, even when no one has used that import yet. When the scanner finds such a target through TypeScript or JavaScript project paths or baseUrl, it asks you to trace the export before switching. A local file may forward the intended component. Confirm what the app builds and exercise the control. A missing redirect warning cannot establish that the route works. For TypeScript project references, the scanner uses the matching referenced projects. A build that ignores references can resolve the same file differently.

Direct imports through npm aliases are grouped under the declared target. Two dependency names may point to the same canonical package with different declared version specs. When a statically written JSX import uses such a group of unambiguous declarations in one importing package, the inspection and report scope show direct written JSX counts per dependency name, including zero written uses. Package-wide scores group the names together. They cannot establish migration between the installed versions. An alias-only manifest does not isolate a dependency version; use the canonical package name for the package-wide measurement and inspect the actual dependency separately. Written-name counts omit indirect aliases and wrappers, may include local or blocked paths, and do not verify actual installed versions. The initial `--package` inventory skips project path resolution and omits direct imports with a verified foreign local dependency. With `-m`, **Local or blocked package paths** separates uncounted imports whose listed path or npm target resolves locally, redirects elsewhere or cannot be used, for example because a file was ignored or failed to parse. Check the dependency declaration and project configuration before expanding the manifest. A repository-local path alias with no eligible package identity can leave every system use unresolved. If both measured counts are zero, adoption is not computed. Do not treat blocked paths or an empty findings list as evidence of low or complete adoption. These hints appear in the inventory and scan display only.

**A higher score or a missing finding cannot prove a migration.** Adding system sites can raise adoption while every native control remains. Splitting a single system component into several mapped composition sites can also raise adoption and override-free rates with the same raw and meaningful-override counts. Compare the counts, original control and actual behavior. A changed import path, an unrecognized tag alias or an excluded file can change what counts. Trace the original control across revisions and check its callers. One shared JSX site can affect many screens.

**Native candidates may already use design system CSS.** A library's HTML and CSS patterns can style native JSX even when the React-component score counts it as an alternative. Check the CSS and component policy before proposing a replacement. Review related tags, such as a table and its rows and cells, as one implementation decision. For native lists, check the rendered parent permits a list, the ordered or unordered list type and the direct list-item children. A system list item may render a different element when made interactive. Verify accessible names and avoid nested interactive controls. Preserve intentional read-only lists when that is the appropriate structure. Native button advice also flags directly written state attributes (aria-current, aria-pressed, aria-expanded, aria-haspopup, aria-controls, aria-selected and aria-checked). Check their effective values, selected or disclosed state, accessible name and focus behavior against the replacement API. A written attribute may be dynamic or overwritten by a spread. Review spread-only state and actual runtime behavior in source. For native forms, verify rendered form identity, action, method, encoding, submitted names and values, validation defaults and native or programmatic submission. A hidden form or one with no visible controls may still be required. When switching between form APIs, test mounted and unmounted field values, conditional-field cleanup, blur/Enter and composition commits, and whether a submit can overwrite concurrent edits to unrelated settings. Use synthetic values and verify the actual callback payload and save boundary. Equal adoption or fewer findings cannot establish safe persistence. Keep an intentional native control if no suitable system API preserves its behavior. For a mapped native label, check that `htmlFor` matches the rendered labelable control’s `id`, or that the label wraps the intended control. Check the effective accessible name, activation and focus. A wrapper can discard an injected id or ARIA attribute, and a compound root may render no element. Native input findings also call out a direct written native `label` parent. Some library controls render their own label. Check the label API and keep the accessible name, activation, state, event contract and form value when changing the structure. Check indirect labels or other associations in source as well. For a native input with a written `defaultChecked` prop, check the actual controlled or uncontrolled state and form-reset behavior. A component may maintain its visible indicator separately from the native input. Verify that reset restores the native checked state, visible mark and submitted value together.

**Check component slots.** Passing `Typography` as a slot value adds no JSX site. Writing `<Typography>` directly can raise adoption even when the library already rendered it. Check the library version and the props that reach the text. For example, MUI 9.6.0 `ListItemText` skips its own typography wrapper for a direct child of that type. A `noWrap` setting on the slot can then stop applying.

The offline review groups native candidates, meaningful overrides, class-only notes and token findings. Use the component filter to see a repeated pattern together. **Component sample** and **Token sample** are separate seeded draws of up to 50 findings from the original JSON order, independent of the terminal limit. Use the full set when smaller and mark the 50-item check as pending. The optional feedback download contains counts and structured choices only. Feedback format 3 records self-reported reviewer type and adds `componentSampleByGroup` for native alternatives, meaningful overrides and class-only notes. These three groups partition the same component draw. They overlap the full review groups. Compare each group with the private worksheet and check how many items have both answers. A high overall result can hide errors in the small number of findings that affect scores. The `confirmedChangeOrGap` count covers findings marked correct and proposed for a product change or system gap. It does not measure implemented changes. No information is sent automatically.

When two controls share a line, use the column in the review list and confirm the full path in the detail pane. Across revisions, open both files and check which action each control performs. Two identical buttons can trade places without changing the reported coordinates.

In **Component sample**, check how many native alternatives and meaningful overrides were drawn from the report. “0 of 4 drawn” means four findings exist outside the sample. “None in report” means the scanner reported none in that group. Finish the original draw first. Use **Optional checks outside the sample** to investigate remaining score-affecting findings. **Back to component sample** returns to your place. Extra answers count in the full review and private worksheet only. The ordinary category lists include sampled items too. Editing those changes the sample answers.

**Keyboard review.** On wide screens, press Tab after the list or range selector. Press Enter on **Skip to current finding** to bypass up to 50 rows, or Tab again to browse them. At either end, the finding number receives focus when the navigation button becomes unavailable. Press Tab to continue. **Clear answers** returns keyboard focus to the first question and keeps the private note.

### Check exactly which JSX sites counted

Two revisions can have identical reports and credit different unflagged sites. Before acting on the baseline, compare the openings you identified in source against the counted rows in both directions. A review of reported findings alone cannot reveal omissions. To check the bundled example from a checkout, run this once with a fresh private output directory.

```sh
npm run scan -- fixtures/shop -m fixtures/acme.json -o reports/audit/usage.json --sites reports/audit/sites.json
```

Expect six rows. Format 1 records one row per counted opening tag in scan order. Each has a root-relative `file`, one-based `line` and `column`, mapped `component`, `kind` (`ds` or `raw`) and one-based `findingNumber` in the JSON findings array (null for an unflagged system use). JSX columns point at the opening `<` and count UTF-16 code units. Each tab counts once regardless of its displayed width. Count repeated occurrences separately. Ignored files, parse failures, unmatched tags and token findings contribute no rows. Check the original locations and callers in source, including any you expected but cannot find in the list.

`manifest.sha256` in the report covers the serialized, parsed mapping and options. Hash the original file separately if you need to check exact input bytes. `reportSha256` covers the exact report bytes. `parsedSourceSha256` covers the parsed JS/TS paths and text. Both can match even when changing alias configuration moves credit between sites. Compare the rows themselves and retain the exact revision, configuration, mapping and exclusions. When two libraries share one component label, even identical rows can hide a switch between them. Trace the selected imports through the actual package and TypeScript configuration. Neither hash authenticates the run.

**Keep the file private.** It omits snippets and absolute paths, but relative paths and component names can reveal product details. Keep it outside version control and feedback. It is off by default. Enabling it leaves the score, terminal summary, JSON, review and downloads unchanged.

**Write safety and recovery.** Use fresh paths in a trusted local directory without concurrent edits. The scanner refuses occupied site paths (including broken links) and overlapping outputs. With `--sites`, it stages complete files, checks hard-link support in the report directories, moves prior reports into private sibling folders and creates each output exclusively, with the site file last. If installation fails it tries to restore both prior files. It checks file identity and bytes before withdrawing a replacement and refuses to restore over a new occupant.

These are separate filesystem operations. Readers can see missing or mixed versions. Interruptions, competing edits, cleanup or restore errors can leave an incomplete set. Ordinary runs without `--sites` still replace reports individually. **On any error, stop and keep the files private.** Check the error and any `*.recovery-*` folders beside the reports. Preserve those folders and any temporary files. Compare `previous` (saved original), any `withdrawn` file and the current paths with your trusted copies. Recover verified files into a separate directory without overwriting anything. Rerun into fresh paths and use results only after a successful exit.

### Find the callers behind a withheld count

Suppose a form has a `Form.Item` around a `Radio`. The scanner may recognize the Radio but withhold the parent because another file passes `Form` to code that could change it. A margin on that parent can affect the layout without appearing in the findings.

When mapped inspection says **Mapped compound paths withheld**, check the example references to the root. Then run the following from the scanner checkout with the same product, mapping and directory options. Use a private terminal. Paths and component names can be sensitive.

```sh
node dist/cli.js inspect ../my-product -m product.json --withheld
```

This prints JSON to standard output and writes no file. Keep it out of shared logs and feedback. Format 1 lists each withheld opening once in source order, with the relative file, line and column of the opening `<`, mapped label and reason. Columns count UTF-16 code units from one. Look for `style`, `css` or other configured names in `writtenProps`. A named prop can be empty. A spread can supply or overwrite a prop, so check `hasSpread` and read the caller. Verify which component runs and test the behavior before changing anything.

These rows are outside both scores. They can overlap with uncounted direct imports. An empty list says nothing about unlisted exports, unresolved wrappers, skipped files or other omissions. Check eligible and parsed counts first. Compare `parsedSourceSha256` with the private `--sites` list from the same scan scope. A match covers parsed source paths and text only. Preserve the scanner version, manifest, options, package metadata and revision separately. An alias change in package.json can change the list while the source hash stays fixed.

### Save and resume privately

**Before restoring, verify the source.** Two revisions can produce identical reports, sample positions and downloads. For example, removing text truncation can change a list row without changing any counted tag. Restore can accept the earlier answers. Check the original revision, local edits, mapping and configuration first. If any differ or cannot be verified, keep the reviews separate. If you saved `--sites`, the [pilot](PILOT.md#optional-check-before-restoring) includes a single command to repeat the inspection and scan, then compare the saved inventory and three scan files in a fresh folder. Keep a separately trusted baseline.

Select your actual reviewer type and assistance under **Export feedback**. Close the dialog and use **Private worksheet → Save private worksheet** before leaving. This separate local JSON contains file paths, positions, both answers, private notes, survey choices and a fingerprint of the report and draw. Keep it with the exact source revision, manifest and review HTML. Closing or reloading clears the tab. Open the same review in a blank tab and use **Restore worksheet** to resume. Resume starts at the first unfinished component, then the first unfinished token, then any other finding you started. Both answers are required for completion. A list can be complete while another still needs review.

Restore checks the worksheet before applying any answers. It rejects invalid UTF-8, duplicate or unexpected fields and empty rows outside the samples. Harmless changes to JSON spacing or object key order can still restore. Keep the original browser downloads intact for any exact-file comparison. If a file is refused, preserve it and try an earlier trusted save in a fresh tab. Record any missing work. A successful restore cannot detect every edit to a valid file.

Automated, AI-assisted and scanner-author choices rule out an independent label. Saving or closing the feedback dialog locks that choice for this review, including after edits and restore. You can still disclose assistance after initially choosing independent review. Each reviewer should start with a blank copy. A file match cannot authenticate the person or prove the source was checked. Record those facts separately.

New scans need separate output paths. Even the same seed can select different locations after the finding set changes. Keep the baseline intact for comparison. The aggregate feedback JSON omits paths, notes, individual answers and the fingerprint, so it cannot restore progress or identify its run. Save both downloads together without edits between saves. Matching totals alone cannot prove they belong together. Zero token findings can mean tokens were off or the scan found only verified values. Check the original report.

## Measure token usage

Pass a token catalog to enable the third metric. A scan without token settings keeps the original component and override report. For exact replay keep the catalog filename as well as its contents. With `--tokens`, renaming the same file changes the effective manifest hash and the worksheet key.

```sh
mkdir -m 700 token-practice &&
npm run scan -- fixtures/shop -m fixtures/acme.json --tokens fixtures/shop.tokens.json --out token-practice/usage.json
```

For the installed package, run this from the directory containing `node_modules`. Both examples require a new `token-practice` folder. To retry, choose a fresh name throughout the block.

```sh
kit=./node_modules/consumption-scanner &&
mkdir -m 700 token-practice &&
./node_modules/.bin/dsconsume scan "$kit/fixtures/shop" -m "$kit/fixtures/acme.json" \
  --tokens "$kit/fixtures/shop.tokens.json" -o token-practice/example-tokens.json --review token-practice/example-tokens.html
```

The checkout example has two verified references and four hardcoded values, giving **33.33% token usage**. The 8px margin matches `var(--ds-gap)`. A missing border color reference appears separately. Use the same catalog and scope when comparing token reports.

**Token usage** = verified token occurrences / (verified token occurrences + hardcoded values). Every scorable occurrence contributes, including repeats in shorthands. A shared static object is inspected once at its definition. Style values on native elements and on components outside the manifest are included. Neither the component adoption nor the override formula changes.

**Follow CSS variables to the property that uses them.** In CSS and React style objects, `--label-color: #333` defines a variable. It adds nothing to token usage. The scanner checks `color: var(--label-color)` against the catalog even if a local definition changes its value. Check definitions on the component and its ancestors before removing an override. An inline `style` prop can still count as a component override. The scanner follows simple shared style objects but can miss values passed through separate string constants.

**Read font shorthands in context.** In `font: 400 20px/1 Arial`, the scanner counts the weight, size and unitless line height. The `1` means one times the element’s font size. Replacing it with a fixed length can change what a child inherits. RC86 changes these two token checks. For a comparison with an earlier scan, run both revisions again with the same build and catalog.

**Check where a shared number is used.** In `style={{ marginBottom: GAP }}`, a local `const GAP = 4` may also appear in `height - GAP`. Replacing the number with a CSS variable string can make that calculation return `NaN`. Check each use. If you change only the margin, try the form or chart in every relevant theme and check that it still fits.

With token checks on, the terminal and offline review flag certain layout constants outside token usage. The warning counts written properties and shows up to five use locations with their declaration lines. A later spread may replace the value. A component may ignore the prop. The warning adds no scored rows, suggestions or JSON fields.

This check covers direct reads, including shorthand, in object literals written on JSX `style`, `sx` and `css`. It looks for an earlier same-file `const` with a numeric or static string literal on size, margin, padding, gap, position or border radius properties. Normal token exclusions and allowlists apply. Imports, aliases, nested objects, calculations, separate style objects and namespace declarations can escape the warning. Changing a constant can leave all scores unchanged.

**Check written JSX paint attributes.** Token usage covers supported style contexts, not arbitrary `color`, `fill`, `stroke`, `stopColor`, `floodColor` or `lightingColor` JSX props. When an eligible parsed file has a directly written static CSS-like color or whole `var()` value in one of these attributes, the terminal and offline review show a separate count and up to five source locations. This is a written-attribute observation, including potentially overridden props, and it does not affect any score. Dynamic values, enum names, unsupported paint expressions, allowlisted values and other props can be omitted. JSON alone omits this warning. Check what the receiving component passes to the renderer. A valid web theme reference can fail in a standalone SVG/image or non-browser rendering engine. A literal can be the appropriate representation there. Verify the intended output and its actual renderer before replacing a color or inferring migration success.

**Check shared style warnings.** A single declaration such as `padding: 2` can mean a spacing step in MUI `sx` and two pixels in React `style`. If the detected uses disagree on the property or how to count the value, the scanner excludes that value from token counts and suggestions. Other values in the object still count once when their interpretations agree. In that case the reported context is the first in alphabetical order. The terminal and offline review show the number excluded and up to three locations. JSON alone omits this warning. Keep the review with the report and check each caller before comparing scores.

**Check the local theme before applying a suggestion.** MUI examples such as `theme.palette.grey["300"]` assume a suitable `theme` is in scope. For aliases in `sx` and supported styling callbacks, the scanner checks which parameter the reference uses. Conventional names such as `theme` still match by spelling. Confirm the actual binding and provider value at the call site. A provider can change what renders without changing the scanned files.

**Verified means the reference name matched the catalog.** A misspelled variable replacing a literal can raise the percentage by shrinking the denominator. Compare verified and hardcoded counts, unresolved catalog references and other unverified references. Check the actual provider, selector and theme at the site. A local override can change the rendered value while leaving every count unchanged.

**0% means no detected reference matched the supplied catalog.** Check that the catalog covers the app’s theme, aliases and utility classes. Both the terminal and offline review flag the number of unverified references excluded from the token score. A partial catalog can leave many references unverified even when the score is above 0%. A different utility mapping alone can move the score on identical source. Without a catalog or a scorable denominator, the rate is undefined.

### Supply a catalog

`--tokens <file>` is relative to the working directory. Alternatively put a `tokens` object inside the manifest. Its `source` resolves relative to that manifest and a CLI path takes precedence. Spaces in the path are significant. Verify `tokens.catalog.sha256` against the intended file. Only `scan` opens the catalog.

```json
{
  "tokens": {
    "source": "./tokens.json",
    "prefixes": ["--ds-", "$ds-"],
    "primitives": ["color.green.500"],
    "allowlist": ["1.25rem"],
    "utilities": {
      "p-sm": { "property": "padding", "token": "spacing.sm" }
    }
  }
}
```

- Supply one JSON, CSS or SCSS file. JSON supports nested scalar values, Style Dictionary `value` and DTCG `$value`, dimension objects, sRGB colors and whole-value aliases. CSS names retain `--` and Sass names retain `$`. Catalog names are case-sensitive. Whole-value aliases need a path to a declared value. For conflicting stylesheet definitions, one such path keeps the name eligible, but the scanner offers no fixed replacement through that name. It does not evaluate the cascade, fallback behavior or mode availability. Unreadable, unsupported or empty catalogs are input errors.
- `tokens: {}` enables a count-only scan. Without a catalog, usage is null and hardcoded values remain visible. For a token-only scan, set `components` to `[]` and include a `tokens` object. This object is required even with `--tokens` when the component list is empty. Keep `version`, at least one `packages` entry and `overrideProps` (which may be `[]`).
- JS token paths and variables under the configured prefixes without a resolved catalog entry are reported as `ghost` findings (unresolved catalog references). Other unknown references appear as unverified. Neither counts toward usage. The default prefixes are `--ds-` and `$ds-`. A ghost can be a declared alias with missing or cyclic targets, an intentional local variable or an unknown name. The scanner flags catalog declarations and the first matching custom property or Sass variable declaration in the same parsed stylesheet when available. It does not establish whether that declaration applies at the reference or search other source files for definitions. Check the actual theme imports, selector and fallback, or Sass scope and assignments, before replacing anything.
- Listed primitive names count as verified and receive a warning. `allowlist` excludes exact values and references. Zeroes, 100%, 1px border hairlines, `auto`, `inherit` and `currentColor` are excluded. A 1px corner radius still counts.
- Map one exact class per `utilities` key. Both commands reject whitespace in class names or properties, the reserved key `__proto__`, blank token names and properties without a supported token category, even for unused mappings. Use names like `borderRadius` or `border-radius`. Category recognition cannot catch every typo or verify the class actually applies that property. The scanner also reads common static arbitrary values such as `bg-[#123abc]` and `p-[13px]`. It never runs a Tailwind config.

### Read the token results

In CSS, `color: light-dark(var(--ink), #fff)` contributes a reference and a literal. Both branches count, even when they repeat a value. The browser shows only the active branch. This check covers whole values on supported color properties, including simple hex and named colors, primary variables, basic comma-separated RGB and HSL, and unweighted two-color sRGB mixes. It skips complex expressions, SCSS and JS style objects for this function. Rescan both revisions with the same scanner build before comparing token percentages.

The terminal leads with exact replacement candidates. JSON retains all token findings and references, plus counts by directory and category. Match values are normalized conservatively, preserving units. A literal shadow can count as one composite value. When several names share a value, the alternatives appear with the finding. A near color has equal alpha and CIE76 ΔE at most 5. The scanner presents suggestions for review. It never changes source.

The scanner reads React `sx`, `style` and `css`, static slot styles, supported MUI and Emotion helpers, styled-components, TSS `makeStyles`, CSS, SCSS and CSS Modules. Each style finding points at the value in the source. The active catalog file itself is excluded from stylesheet coverage, including aliases to the same file through directory links and hard links. A separate copy with identical contents still counts if eligible. Use stable local files with reliable file identifiers. When identifiers are unavailable, real paths alone may miss hard links. A stylesheet parse error is listed separately in `tokens.stylesheets.failures`.

- JS paths such as `theme.palette.primary.main` and `tokens.color.brand` look up `palette.primary.main` and `color.brand`. Static `theme.spacing(2)` looks up `spacing.2`. Each finite, nonzero numeric argument in a static spacing call counts once. A custom `spacing.0` match stays a catalog label because a zero step is excluded. A property such as `theme['spacing(1)']` is a name lookup. With `@mui/material` or `@mui/system` listed, `theme.spacing()` looks up `spacing.1` and `theme.spacing(2, "auto")` counts only the numeric step. Other mixed or dynamic argument lists are skipped. Matching uses syntax and the manifest. An unrelated object named `theme` can match, and a renamed provider can be missed.
- With `@mui/material` or `@mui/system` listed, numeric `sx` spacing values use the theme scale. Numeric React `style` dimensions use pixels. Runtime variables, application logic, arbitrary composed styles, dynamic class fragments and unsupported CSS properties can be missed.
- For a string such as `sx={{ borderColor: 'divider' }}`, check whether the tag resolves to a supported component of a listed MUI package. The scanner looks for `palette.divider` in the catalog. A bare name needs a declaration. A dotted name such as `text.secondary` can also appear as an unverified reference or a ghost. A catalog entry can take precedence over a CSS color name. The default transform preserves `grey` on `color`, `bgcolor` and `backgroundColor`.
- This lookup follows the default MUI System 9.6 palette keys. Along with those three keys it covers `outlineColor`, `borderColor` and the four physical side colors such as `borderTopColor`. It skips `fill`, `stroke` and `background`. Explicit reads such as `theme.palette.divider` are checked separately.
- Supported exports include Box, Grid, Stack and Container in both packages and most Material components. See the component lists in the React styles adapter. They can count in token usage even if you left them out of component adoption. A local wrapper, a slot or a component that only forwards props to a child such as Tooltip can hide an actual use. Check the installed version, theme provider, responsive keys and custom `sx` configuration. A matching name does not verify the rendered color. Re-scan both revisions with the same build when comparing token rates.
- In style templates, a computed name such as `var(--ink${mode})` or a partial literal such as `#fff${alpha}` is uncertain. The scanner skips those fragments and can still count separate static operands. A direct path followed by a unit, such as `${tokens.space.md}px`, is a reference. The catalog verifies the name only. Complete static references followed directly by a terminal `!important` in CSS-in-JS declarations are counted. React inline styles cannot set CSS priority this way. Incomplete shadows and colors may hide uses. It does not evaluate substitutions.
- In a simple `font: 16px/24px Arial` shorthand, explicitly named font-size and line-height suggestions respect their positions. Neutral token names, unusual naming conventions and complex font expressions still require review.
- The SCSS adapter parses declarations without compiling Sass, following imports or evaluating mixins. Terminal and offline review scope guidance gives examples of unverified Sass references with a same-sheet declaration. The first written declaration is a clue, and changes to its value can leave every score unchanged. Check scope, subsequent assignments and compiled values at the use sites. This warning is outside the standard JSON and does not turn a local alias into a verified token. The first argument of `var()` is checked, and fallback literals are skipped. Catalog variables with conflicting theme values can verify a reference but are excluded from replacement suggestions.
- Check `tokens.catalog.sha256` separately from `manifest.sha256` when comparing runs. Changing a catalog under the same filename can move token usage without changing the product or manifest hash. A CSS variable declared inside one component's selector may be unavailable elsewhere and may take precedence over a root-level override. Verify the selector, theme and purpose at the proposed use before substituting an exact match. A complete theme catalog can improve the measured rate on unchanged product code. A token-path rename can also leave the rate unchanged. A literal-to-token change at a local Sass or CSS custom property declaration may leave the usage sites and their counts unchanged. Compare the declarations and compiled output under representative themes and root font sizes before recommending a substitution. Compare the reference locations, unresolved counts and effective values across all relevant theme modes. If both the source and catalog changed, compare both source revisions against a fixed catalog as well as their corresponding catalogs. Review priority and rendered contrast before replacing a color.
- The token parser, matcher and property rules adapt code from [southleft/ds-audit](https://github.com/southleft/ds-audit). See [the MIT notice](THIRD-PARTY-NOTICES.txt).

## Define what counts

```json
{
  "version": "1.0.0",
  "packages": ["@acme/ds"],
  "overrideProps": ["sx", "style", "css", "className"],
  "components": [
    { "name": "Button", "export": "Button", "replaces": ["button"] },
    {
      "name": "Checkbox",
      "export": "Checkbox",
      "subpaths": ["@acme/ds/Checkbox"],
      "namedSubpaths": ["@acme/ds/forms"],
      "replaces": ["input[type=checkbox]"]
    }
  ]
}
```

- `name` is the reporting label and must match `[A-Za-z_$][A-Za-z0-9_$]*`. `export` is an exact package export or an explicitly declared dotted member path, with an identifier in each segment. Set `package` to restrict the entry to one listed library. Otherwise it applies to every listed package. For example, `{"name":"BreadcrumbItem","export":"Breadcrumbs.Item","package":"@primer/react-brand","replaces":[]}` counts the declared member. Mapping `Breadcrumbs` itself counts its own JSX opening. Select each member intentionally and review the related structure together.
- When two packages expose `Button`, give each a different label and restrict each to its package. Assign a given native selector only once. If the scanner flags an npm alias, look up the reporting label in your manifest. The finding leaves out the import path because the package name may lead to the wrong library. Check which package the app loads and which component the file imports. If the name is taken, give the verified import a different local name. Expanding approved packages can raise adoption on unchanged source. Rerun both revisions with the same approved mapping.
- If you pool two packages under one label, a switch between them can leave the score, findings and counted location rows identical. For a migration between libraries, use separate labels from the start and check the original import and caller. A component can show 100% simply because no native alternatives were assigned to it.
- `subpaths` lists exact module paths whose **default imports** refer to this component. For a dotted export, the same member segments follow the default import (for example, `Menu.Item` with `@team/ui/Menu` maps `import M from '@team/ui/Menu'; <M.Item/>`). Use `default.Item` for a member of the package root's default export. Both subpath lists add to the package-root mapping by default. Wildcards are rejected.
- `namedSubpaths` lists additional exact module paths for this **named export**. The example credits `import { Checkbox } from '@acme/ds/forms'`. Verify each path against the library entry point before adding it. Same-name exports across versioned entry points can expose different props, refs, keyboard behavior and callback contracts. Review them individually before assigning a shared component label. `inspect -m` highlights matching names on uncounted paths when a single mapped label is a candidate, including groups too small for the main list. With multiple possible labels, review the uncounted direct imports and choose the actual contract. Once both paths are mapped to one label, mapped totals pool their sites. Use the direct `inspect --package <package>` inventory on both pinned revisions and trace source bindings to evaluate an entry-point migration. Aliases and re-exports resolve as usual.
- Set `"includePackageRoot": false` on a component to count only its declared exact `subpaths` and `namedSubpaths`. At least one is required. For example, `{"name":"ModernForm","export":"Form","package":"@team/ui","includePackageRoot":false,"namedSubpaths":["@team/ui/modern/form"],"replaces":[]}` counts that named export and leaves a root `Form` import uncounted unless it has a separate mapping. A separate `LegacyForm` label can map the root export. Use separate labels only for verified distinct public contracts. If both paths expose the same mutable compound object, map the equivalent member routes under one label to retain the related-route guard. The scanner cannot establish runtime alias identity across separately mapped labels. The option changes the explicitly mapped population. Freeze the revised policy and rerun both revisions before interpreting any change.
- A conditional tag such as `const Field = multi ? Input.TextArea : Input` has two possible identities. The tag `<Field/>` stays outside the count. If a local constant only supplies direct tags returned on their own or under HTML elements or fragments, other explicit `<Input.TextArea/>` sites can still count. Strict identity comparisons and simple truth tests also leave those sites eligible. Check whether a component receives or changes a reference elsewhere.
- A template tag can receive the component itself. React also keeps the tag in `element.type`. An assignment through either route can replace a member. The scanner checks direct JSX elements, static captures and selected copies of their type for possible changes. It also checks local helpers that return JSX when code reads the returned element’s type, including through a written `props.children` path. It considers possible return branches without predicting which one runs. It never grants credit through `element.type`. This assumes ordinary rendering, metadata reads and string conversion. Check custom coercion, imported or dynamic calls, indexed children and indirect mutations by hand. A withheld path can also appear among uncounted direct imports. Check the existing mapping before adding anything and avoid summing the two groups.
- For compound members, static named, default and namespace imports, supported local barrels, const aliases and literal keys can identify an explicitly declared member path. The scanner checks eligible source for writes and potentially escaping compound roots and refuses affected member mappings, including related explicitly mapped entry points. The terminal, resolved inspection and offline review identify withheld mappings. For a possible root write or escape, the inspection and the review scope details show source-relative line and column examples linked to affected member labels. Examples are limited to four references per mapped member and six locations in the scan display. Increase inspect `--limit` to see more available examples. Check the reference and the library contract; a flagged reference establishes uncertainty about the root. Confirm any actual mutation separately. Unverified competing external star exports also keep the affected member outside the score. The package contract supplies the member identities; the scanner does not load library runtime code or evaluate external getter side effects, opaque code, or changes outside the eligible scope. Confirm the actual library version and behavior before interpreting a compound mapping. A direct single-argument tagged template from a lexically verified `styled-components` factory can use an exact mapped leaf without invalidating other direct member sites when the result is a local constant used only as a direct JSX tag. The wrapper and its callers remain outside the score. An exported or escaping wrapper, intermediate compound member, other factory, or chained construction remains uncertain. The wrapper can retain its target and static fields, so check forwarded uses and actual library behavior.
- `replaces` lists native tags or literal attribute tests, such as `a[role=button]`. Use `[]` for a DS component with no native match. The most specific supported selector wins. Ambiguous matches, computed discriminators and unlisted native elements are skipped. There is no inferred replacement map.
- A single sign on a numeric literal counts. For example, `button[tabIndex=-1]` matches both `tabIndex={-1}` and `tabIndex="-1"`. Numeric negative zero matches `0`. Arithmetic and unknown variables stay unresolved. Rescan both revisions with the same build when these rules matter.
- Quoted JSX attributes decode character references once. For example, `type="check&#98;ox"` matches `checkbox`, while `type={"check&#98;ox"}` is an ordinary JavaScript string and keeps the reference text. Unknown named references remain text. A numeric reference above the Unicode range cannot confirm a selector.
- A button with a `form` attribute can submit a form elsewhere on the page. If a visible Save control calls `ref.current.click()` on a hidden submitter, check that the replacement forwards the ref to the button, keeps its submit type and still targets the same form. Count actual submit events.
- Check a replacement against its parent. For a native label, check the library’s required form provider, field context, field name and actual control association. A native anchor can act as content within another clickable element. If it has no destination or relies on a parent click handler, check the intended role and preserve keyboard and pointer behavior without introducing a competing focus or navigation target. For a native input, verify the rendered type, forwarded ref, label association, controlled or default value, focus, autocomplete, validation, callback arguments and submitted values. A replacement library can supply a different default for an omitted prop. For a numeric input, verify string-to-number conversion, blank input, min/max and step, blur, pointer and keyboard stepping, and actual submitted values. For a controlled checkbox in a clickable row, trace which handler owns selection and how keyboard and pointer events reach it. Verify each action changes state once and does not duplicate a submitted ID. For a native select, verify the library option and value types, callback arguments, keyboard selection and any parent requirement for a DOM ref. Verify the rendered control’s accessible name and label association, including forwarded id or aria-labelledby where used. The MUI starter maps `option` to `MenuItem`, but a native select, including `<Select native>`, needs native options. A datalist does too. Evaluate the parent and children together and verify keyboard selection and the submitted value. A higher score can hide a lost choice.
- Literal `role` values and `input` or `button` types ignore ASCII capitalization. Other attribute values are exact. Unknown spreads that could replace a discriminator stay outside the score.
- Update `version` when changing the manifest. Duplicate mappings and unknown fields are rejected.

### Counting and scoring

Each opening or self-closing JSX tag counts once. An import alone counts zero times. Forty written uses count forty times. One tag in a loop counts once. Counts reflect static source, including unreachable branches. They cannot measure production traffic, prove bundling or detect runtime output.

| Metric | Calculation |
| --- | --- |
| Adoption | DS instances / (DS instances + raw equivalents) |
| Override-free usage, JSON `overrideRate` | (DS instances − instances with a meaningful override) / DS instances |

A zero denominator yields `{"value":null,"reason":"…"}`. A measured zero is valid. Component and directory rates use their own counts. All listed DS components contribute to adoption, even those with no native replacement. Read the component breakdown alongside the total.

**Which styling changes count?** The terminal and local review name the explicit props that can lower the score, even with zero findings. For a long list, check `overrideProps` in the manifest. Keep reports private because they can include configured names even when those props never appear in source. Class names, unlisted props and spreads can still change the layout.

For example, a library may accept both `style` and `styles`. If you list only `style`, moving a width into `styles` can raise the score while the button stays just as wide. Check that the button fits at the narrowest supported width. Confirm the library's defaults and intended customization options before recommending a change.

**Check what 100% means.** With `overrideProps: []` or `overrideProps: ["className"]`, every counted system site gets full credit for override-free usage. Even `<Button style={{width: 160}} />` does. The terminal and HTML review flag these settings beside the score. When reading JSON, check the matching manifest. The report records its digest, but omits the prop list.

**Override rules.** Only explicit props in `overrideProps` qualify. Verify library-specific styling escape hatches with the system owner, such as ADS `UNSAFE_width` and `UNSAFE_height`. Add them only to an explicitly chosen profile. Freeze that profile for revision comparisons. Changing the prop list can change override-free usage on unchanged source. The most severe prop sets the severity of a single finding for the entire site.

| Severity | Examples | Affects score |
| --- | --- | --- |
| High | Recognizable literal colors or sizes such as `style={{ paddingTop: '16px' }}` | Yes |
| Medium | Other nonempty styling props, including theme references, unresolved variables and `sx={{ p: 2 }}` | Yes |
| Low | `className` alone | No |

**A medium override can be intentional.** A theme callback might distinguish approval from rejection. A computed font size might keep a percentage inside a narrow chart. Check the original and the proposed replacement across sizes and states. Choose **Keep as is** for a justified exception or **Investigate** if the result is uncertain. Both choices are compatible with a correct finding.

A site with several listed props still contributes one finding at its highest severity. When severities differ, the terminal and offline review label each prop. Check the literal on the high prop and assess the remaining props separately. An opening tag can reference several local style definitions. The suggestion names the relevant lines, while a repeated declaration can have its own line inside the style object. Long snippets can omit other props. Open the full source before acting. High severity identifies literal syntax. Check the actual component API and theme for a supported equivalent, including its layout, state and interaction contract. Keep required styles when equivalence is unverified. In a virtualized scrolling region, removing a height cap can improve override-free usage while changing the visible viewport. Moving that same value into a class can improve the score while preserving the layout. Test the real rendering before claiming an improvement.

A fallback such as `marginTop: theme?.space ?? 4` contains a literal size, even when the theme usually supplies it. The scanner checks possible values on both sides of `??` and `||` and skips some obviously unreachable defaults. Check the fallback with a missing value and with zero. A high rating identifies a literal for review. It does not tell you how often that branch runs. A completed template string such as `var(--${key})` cannot trigger a JavaScript fallback just because the CSS variable is missing. Check the resulting CSS separately.

For inline synchronous style callbacks, the scanner checks both concise expressions and explicit returns for literals. It skips returns inside nested functions and does not evaluate which branch runs.

The scanner follows a local `const` style object and simple member paths to classify literal evidence. Grouping a direct JSX prop read or adding an erased TypeScript wrapper such as `style={style as CSSProperties}` preserves that read. An erased type declaration, even one sharing the variable name as in `const style = {}; type style = typeof style`, leaves the style empty. The scanner checks for writes through simple local aliases of retained JSX props before treating an initializer as empty. Nested references, calls and indirect mutation can still hide the value used at runtime. An explicit role can make a native replacement unsafe. Review the role and handlers before changing it. The scanner flags some development-only headers and directory names, including an exact scan-root-relative `dev` directory, for inspection. Verify whether its counted paths ship. They still count until you exclude the paths.

A local style array can start empty and gain styles later. For example, after `const s = [false]` and `s.push({ padding: "16px" })`, `<Button sx={s} />` gets a medium finding. The scanner sees a possible change to the array. It does not evaluate the push, infer a token or prove a rendered override. Reading the length of a local array or pushing onto a separate array in the same plain object does not by itself count as an override. A JSX element can retain the original array, even when you store the element in a list or object. For example, with `const views = [<Panel items={s} />]`, reading `views[0].props.items.length` leaves the array alone. Calling `views[0].props.items.push(rule)` prompts review. Replacing a prop on a copy of the props object leaves the original array alone. A shallow copy of the array may still share objects. Unknown calls, computed paths, shared objects and long alias chains can prompt review even without a real style change. Other indirect mutations can go undetected. Trace the writes and callers before changing code. A local binding named `undefined` can hold an actual style.

For a listed styling prop other than `className`, the scanner can skip a known empty value in a local constant or a plain field. For example, `const opts = { style: undefined }` followed by `<Button style={opts.style} />` contributes a Button with no override. Passing the containing object to another element can expose it to a write. The scanner can flag that field even if it stays empty. Other reads of the object, getters and computed lookups can also leave the value uncertain.

The override detector skips obviously empty values such as `null`, `false`, `undefined`, empty strings and empty objects. It checks direct override props. Spreads, nested slot styles and stylesheet rules do not count toward the override score. Moving `style={style}` into `{...{ style }}` can improve the score while leaving the rendered style unchanged. Check the spread and its callers before crediting a cleanup. A later spread can also replace a direct style that still counts. When moving styles into a class, verify the stylesheet loads in each state. A missing progress bar and a working one can earn the same score. Severity is a heuristic. Findings identify review candidates, and suggestions are never applied automatically.

A mapped inspection, terminal scan or offline review can flag a configured key written directly inside an inline object spread, even when there are no findings. Check the order of props. A later direct prop supersedes that key. An unknown spread can still change the value. This hint covers assignments and shorthand keys it can identify in the object itself. It does not follow separate objects or add findings.

### Review repeated styles

The terminal and local HTML group matching dimensions and hex colors on the same component across two or more files. Select a group in **Repeated styles** to move between existing findings. A declaration line points to the exact style in the same source file. Answers stay attached to the original finding across lists, so a tile with a repeated width and height still counts once.

These groups trace direct literal objects on listed `style`, `css` and `sx` props. They also recognize a single Emotion `css({...})` class from `@emotion/css`, directly or selected from a same-file `@grafana/ui` `useStyles2` factory with one returned object. The class must be on a listed `className` prop. Nonzero numeric `sx` values may use theme units and are omitted. Dynamic styles, imported class definitions, combined classes and the CSS cascade may hide matches or change the result.

A group is a question for the system owner. For example, repeated zero margins could signal that a parent layout needs control of spacing. Moving inline styles to a class or to unlisted props such as `w` and `h` can remove a group and raise the override-free percentage even if the same dimensions remain. Check the source and the rendered UI before drawing conclusions. Grouping leaves the report JSON, severity and score formulas unchanged.

### Scope and coverage

The React adapter parses `.jsx`, `.tsx`, `.js`, `.ts`, `.mjs` and `.mts`. Plain modules can supply re-exports. It resolves static ESM aliases, namespaces, local barrels, direct `const` references, namespace destructuring, simple unmodified JSX registries and some TypeScript wrappers. A type query such as `keyof typeof Controls` leaves the registry unchanged. A direct specialization like `const CTA = Button<'a'>` retains the component binding. Calling a factory is a separate runtime operation. CommonJS, lazy or dynamic imports, arbitrary component factories and runtime selection can be missed. A local wrapper contributes at its implementation. Its callers do not automatically inherit system credit. The separate styled-base inventory covers direct single-argument tagged templates from `styled-components` (default or named `styled`) and `@emotion/styled` (default export), including generic syntax and supported import aliases. A statically linked local alias of these factories can be followed through an eligible source file. For Emotion, it also recognizes direct completed calls assigned to a named constant or exported as the default, with written object or callback style arguments and optional plain static options. It omits unverified factory re-exports, dynamic arguments and options, spread arguments, additional tagged-template factory options, intermediate calls or chains such as `.attrs()` and `.withComponent()`, wrappers of wrappers, dynamic bases, mutable registries and indirect or runtime callers. A linked caller can still change its actual renderer through `as` or its forwarded behavior through styling options. A locally redirected unlisted package subpath can also remain unconfirmed. Check the declared public entry and mapping. It establishes lexical base paths, including compound paths whose identity the scoring guard may withhold.

- **TypeScript import aliases.** After `import * as UI from "@team/ui"`, the scanner can follow `import Save = UI.Button` to a mapped export. Only the JSX use contributes to adoption. Type-only aliases supply no component, and `import UI = require("@team/ui")` is outside this ESM check. Verify the emitted code if your build rewrites imports.
- **TypeScript namespaces.** A namespace containing only types can share a name with a value. For example, `namespace Button { export type Size = string }` leaves a named Button import intact. The same rule applies to a registry and an empty style. Namespaces with executable code can change those values. The scanner checks syntax and bindings without running a full project type check. Verify that the app builds, especially when local types share a name with a value from `export *`.
- **Local objects.** The scanner can follow `const CTA = UI.Button` or `const { Button: CTA } = UI` from a simple local registry such as `const UI = { Button }`. Grouping the object or adding an erased type assertion, as in `const CTA = (UI as typeof UI).Button`, preserves that lookup. An unused alias adds no site. A fixed string key such as `UI["Button"]` or `const { ["Button"]: CTA } = UI` can identify the same field or namespace export. Runtime keys, even an identifier initialized with a string, remain outside this check. Nested objects, getters, spreads and other uses of the registry can prevent recognition. A type alias or interface sharing the registry name can coexist with the value. For example, `type UI = typeof UI` leaves the component lookup intact. Type-only imports and exports also leave these values unchanged.
- **Mutable objects.** After `const item = <Host controls={UI}/>`, writing to `item.props.controls.Button` can replace the component. The scanner checks some same-file writes through props, including destructuring assignments and loop targets. A getter can change another field or expose the object. Destructuring a prop, spreading it or calling `JSON.stringify` can invoke code without a visible member lookup. The scanner checks some array patterns and `for…of` loops over literal arrays. It can miss reads through other iterables, spreads or nested serialization. A harmless getter read, a value export or a later write can suppress valid uses or make an empty style count as an override. Dynamic keys, complex copies and changes inside helpers can still leave stale credit. Trace the binding before acting on a change.
- **External imports.** The manifest supplies the contract. No installed library or lockfile is inspected to verify its exports. A resolved local `paths` or `baseUrl` target takes priority. Otherwise an explicit `npm:` alias in the importing package takes precedence over an inferred workspace of the same name. For example, with `"legacy": "npm:@team/ui@2"`, `legacy/forms` refers to `@team/ui/forms`. Conflicting alias targets are excluded. Verify actual installations and bundler settings separately. Check versions and competing `export *` statements separately. If two external libraries supply the same name, the scanner can credit a component that is absent from the resulting namespace.
- **Local dependency declarations.** A verified relative `file:` or `link:` directory can take precedence over an inferred workspace with the same name. A facade counts when its eligible, parsed export leads to a mapped binding. A foreign owner or a closed export map can block fallback credit. The scanner checks exact keys before wildcard patterns. It withholds fallback when the map omits the route or the selected entry contains only nulls or empty choices. A path under one condition keeps a route possible. TypeScript and the runtime can select different branches. Root shorthand exposes only the package root. Missing or null top-level `exports` leaves legacy paths open. A second declaration cannot erase a known exclusion. A verified compiler redirect can still identify a working component. This conservative rule may omit a use if the installed dependency differs. The scanner reads regular package metadata within the scan root. Missing or unsupported metadata, excluded source and conflicting dependency fields can leave ownership or exports unverified. Check what the package manager installed and what the build resolves.
- **Local imports.** Include local `tsconfig.json` or `jsconfig.json` files, referenced projects and workspace metadata. The resolver uses TypeScript bundler resolution and runtime conditions. It can follow a local facade through root `workspaces` patterns or an explicit `workspace:` dependency. When an import target is missing or blocked, TypeScript can fall through to a declared default export condition. Check conditional exports, bundler plugins and aliases defined in build scripts against your actual build.
- **Package-private imports.** Mapped inspection and scans can resolve `#` aliases from the nearest in-scope `package.json`, including exact entries, wildcard keys and configured import conditions. Explicit project paths keep priority. A missing selected target stays unresolved even when the declaration has a later alternative. Nested private aliases, nonstandard targets and metadata above the scan root can leave uses uncounted. Draft `--package` inventory uses written imports and npm aliases. Verify aliases against the product's build settings before using the score.
- **Star re-exports.** Two modules can export different bindings under one JSX name. The scanner excludes the ambiguous star export even when both bindings share a reporting label. A named re-export can select one binding explicitly. Each external import still depends on the declared package and alias configuration. The scanner does not inspect installed module instances.
- **Excluded imports.** If TypeScript selects a local file that is ignored or fails parsing, that file cannot establish a re-export. For example, an ignored `controls.ts` still takes precedence over `controls/index.ts` for `./controls`. The scanner can check file existence and package metadata without reading ignored source. Even 100% parsing of eligible files can leave some bindings unresolved. Check the import target and exclusions before interpreting a missing site.
- **Workspace redirects.** For a path alias into an excluded system package, the resolved file must identify one mapped runtime entry of a linked workspace. A redirected canonical import must match its own entry. Another file in the same package is insufficient. A canonical root can also map to `src/index` when no runtime entry is declared or resolved. For a source alias into a linked, unbuilt package, the scanner can establish the entry from its own `tsconfig.json` with distinct source and output directories. The source must be included in that project and its exact TypeScript-emitted JS path must correspond to a selected public runtime entry. A second module output tree requires aligned `main`, `module`, and root conditional runtime and declaration exports. The scanner checks metadata and existing paths without compiling the product or reading excluded library code. Verify the build configuration and actual output before making runtime claims. Duplicate names, ambiguous aliases, unsupported build structures, missing metadata or unrelated local targets can leave uses uncounted. If no local target resolves, the written external import can still match the manifest. Inspect the actual files before relying on a score.
- **Owner-declared workspace source entries.** If the linked library is built by another tool, verify its build inputs, output names and package runtime exports. Then optionally add the exact source-to-output correspondence to the mapping manifest:

  ```json
  "workspaceSourceEntries": [
    {
      "entry": "@team/ui",
      "source": "packages/ui/src/index.ts",
      "output": "packages/ui/lib/index.js"
    }
  ]
  ```

  The entry must be a listed package or mapped subpath. Both paths are relative to the scan root and belong to the same declared package. The source must exist, and the output may be unbuilt. Links and traversal are rejected. The selected compiler path must resolve to that exact source in a linked workspace, and the declared output must be selected by the consumer's runtime export conditions. A conflicting or missing resolution can leave a use uncounted, including a written canonical import with no verifiable local target. An ambiguous alias receives no explicit entry credit. Mapped inspection and report scope show the policy and whether it matched during module resolution. This is a configuration assertion requiring verification of the real build, exported API and runtime behavior. The scanner checks metadata and path existence and never executes the bundler or reads excluded library source text. Keep the field fixed between scans. It changes the manifest fingerprint and can change the score without any product edit. A scope with differently built entries may require separate policies. Treat the configured relative paths as sensitive when sharing the review or terminal log.

Discovery skips symlink entries, dependency and common build folders, names such as `tests/`, `fixtures/`, `*.spec.tsx` and `*.stories.jsx`, and whole packages whose `package.json` name matches the manifest. If the scan root itself has a listed package name, expect zero eligible files. **Check the owner of a subfolder before scanning it.** Discovery does not read parent package names above the root. Starting inside the library can count its internal native controls while missing its relative component imports. Keep that measurement separate from product adoption. Directory names are case sensitive. Paths such as `Tests/`, `playwright/` and `*.e2e.ts` can be included. See `src/adapters/react/sources.ts` in the checkout for exact patterns.

Some products use a conventional test directory name for actual production UI. Rocket.Chat, for example, has `apps/meteor/client/views/e2e` for encryption views. After verifying the intended source, explicitly open that directory without changing the ordinary defaults. For direct inventory, `inspect /path/to/product --package @team/ui --include-default-dir apps/meteor/client/views/e2e` uses the chosen path relative to the product root. For repeated mapped inspection and scanning, add the optional top-level manifest field `"includeDefaultDirectories": ["apps/meteor/client/views/e2e"]` before freezing your inputs, or supply the same repeatable CLI option on both commands. CLI values replace the manifest list.

The opt-in accepts exact, case-sensitive directory names that discovery normally skips for tests, stories, fixtures or mocks, including `e2e` and `cypress`. Use root-relative paths with `/` or `\` separators and no `.` or `..` segments. An explicitly included directory keeps normal filename exclusions and nested skipped directories. If you need to open a nested skipped directory, explicitly include its skipped ancestor too. Paths through protected folders (including dependencies, build, generated and repository metadata), links, ignored paths and listed system package implementations are refused. The scope output lists the canonical included paths. `manifest.sha256` covers the effective list in sorted, deduplicated form. The JSON schema is unchanged. Preserve the manifest, CLI options and ignore rules for comparison.

**Check whether the design system has a package boundary.** A source alias such as `@components` pointing to an application’s own source directory is outside the package manifest contract. Same-name hints can identify some written imports, and an npm-shaped alias may appear in the draft inventory without verifying its implementation. Use `inspect -m` to check redirects and trace the actual local entry, wrappers and rendered behavior. Measure a separately listed legacy package as its own policy. Its score cannot establish adoption of an internal source-alias library.

**Check reported package declarations.** The draft and mapped inventories, terminal scan and offline review report when directly written JSX imports from a listed package have no matching package name or dependency declaration in the available `package.json` files along their ancestor paths inside the selected root. Restore the owning package metadata and compiler paths before relying on that count. A declaration does not verify that an import resolves to installed package code or the expected implementation. The warning counts direct written import sites, including imports that may be uncounted or redirected. Indirect barrels and dynamic component uses still need source review. Eligibility, bindings and scores stay governed by the explicit mapping.

**Keep dependency metadata inside the measurement root.** For example, OpenSearch Dashboards declares `@elastic/eui` as an npm alias for `@opensearch-project/oui`. Starting at a nested application directory can hide that declaration and yield zero canonical matches, or give the written alias credit without verifying its target. Check the owning product package and use the canonical package in the manifest. If the declaration is at the product checkout root, choose that root and constrain the source population with a root `.dsconsumeignore`. For example, to measure `src/features/dashboard` in a checkout with the dependency declared at its root, explicitly reopen each ancestor and the intended subtree.

```gitignore
/*
!/src/
/src/*
!/src/features/
/src/features/*
!/src/features/dashboard/
```

The root package and compiler metadata remain available for resolution. Review the eligible file count and source sample, retain the exact filter, and use it in both inspect and scan. Include only authorized source. A sparse local copy with the same root-relative paths, metadata and filter is another way to bound a rehearsal; record unavailable dependencies and support modules separately.

Only the scan root’s `.dsconsumeignore` supplies additional exclusions. Nested ignore files and `.gitignore` do not apply. Use gitignore-style patterns, for example

```gitignore
apps/playground/
**/*.preview.tsx
```

Every eligible file contributes to parse coverage. Files with syntax or read errors appear in `coverage.failures` and contribute no counts. The terminal shows up to five errors. Check coverage before comparing results. For example, 968 of 1,019 files is just below the 95% minimum. When rounding would hide the difference, source and stylesheet coverage show `<95%` or `>95%`. The JSON keeps the unrounded fraction. A high parse rate cannot establish complete resolution, an appropriate denominator or production reach.

### JSON contract

Without token settings, the scanner emits the original [v1 JSON Schema](schema/report-v1.json). Token-enabled reports use [schema v2](schema/report-v2.json), which preserves the component fields and adds a separate `tokens` section. Use `tokens.totals.tokenUsage` for the third rate, `tokens.findings` for the review list and `tokens.references` for evidence behind verified and unverified counts. `schemaVersion`, `scoringVersion`, `scannerVersion` and the manifest version and fingerprint are separate. Rates are fractions in [0, 1] or null with a reason. Each finding has a relative path, one-based line and column at the opening tag or style value, a bounded snippet and a suggested fix. Component findings are ordered by path and position. Token findings are grouped by match type with exact matches first. The report excludes timestamps and absolute scan roots for repeatability.

## Validation and development in the scanner repository

From a prepared checkout, run the following with its existing development dependencies. The default tests use local fixtures. They require no product checkout.

```sh
npm run check
npm test
npm run format:check
npm run beta:check
```

Type checking covers source and tests. `npm test` builds the CLI and exercises it alongside parser and scoring tests. `npm run beta:check` runs fixed positive and negative cases, edits, exclusions, partial parses, scope and repeatability checks. `npm run schema` regenerates both schemas. Check `git diff -- schema` for unintended changes.

The guided beta candidate has passed automated fixture tests and repeatability checks on 11 pinned public React product scopes. The exploratory evaluation records and independent review materials are retained privately. Automated agreement cannot establish independent human accuracy or team value. The next evidence is an independently checked finding sample and a supervised product evaluation with source-first counts, a recorded decision and a checked outcome.

## License

Consumption Scanner is available under the [MIT License](LICENSE). See [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt) for attribution. Npm publication is held while the guided beta is evaluated.

[Give feedback](#give-feedback) on the guided beta.
