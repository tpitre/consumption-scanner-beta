# Measuring the first useful result

Coordinator supplement to the [pilot record](PILOT-RECORD.md). Agree on the rules before anyone starts. Use only an authorized local product. Keep a private copy per organization. Use anonymous IDs and leave unknowns blank.

## Start the clock before setup

Start at the first setup step, including any required practice, tool preparation, choosing the product scope, inventory and manifest work. Keep elapsed time across failures and retries. Record interruptions and any excluded breaks under the rules you agreed on. Keep both the raw durations and cumulative totals. Never restart the clock after help.

| Attempt and outcome | Elapsed seconds this attempt | Cumulative seconds | Help, from whom and when | Remaining doubts |
| --- | --- | --- | --- | --- |
| | | | | |

- **First product output** is the first completed scan of that product. Practice and inventory alone do not qualify.
- **First trusted result** is the first time the team has checked the scope, mapping, parse failures and known positive and negative examples sufficiently for its stated decision. This time includes those checks and cannot precede the first output. Record what was checked and any unsupported cases.
- Record parsed and eligible source files separately. Require at least 95% parsing. For a token decision also record parsed and eligible stylesheets separately, inspect failures and verify the catalog, utility mapping and example references. In a synthetic check one parsed JSX file showed 100% token usage while the only stylesheet failed to parse. Fixing the stylesheet exposed a hardcoded value and lowered usage to 50%.

## Count the same teams through all three steps

1. **Setup** requires a trusted result within 900 seconds without author help through that point, including practice. First output at 900 seconds leaves setup open until trust is recorded. First output after 900 seconds already misses the target even if trust is unknown. Sum before rounding up to whole seconds for an organizer. For example, 620.1 plus 279.9 is 900. Keep exact times and all assistance separately from the browser survey, which asks about the first scan and product support. Leave ambiguous effort bands unanswered.
2. **Value** needs a documented decision the team would have missed or investigated more slowly. Record the prior plan, usual method, comparable minutes if measured, what changed, exceptions, actual outcome and any unsafe suggestion. Separate observed time from estimates.
3. **Repeat use** requires a voluntary attempt at the next ordinary change. Record who initiated it, why and what happened. A requested rerun leaves this question open. Flag failed voluntary attempts for investigation even when the team chose to try again.

Keep declined, abandoned, incomplete and unsuccessful trials. Do not substitute successful retries for earlier attempts. Look for the same two of three independent organizations to meet all three criteria. Investigate material risks before expanding even then. A practice session or a saved summary cannot supply the independent source review or establish organizational value.
