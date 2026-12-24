# Tenet concepts

## The document ladder

| Level | What lives there |
|---|---|
| L0 | Vision and intended outcomes |
| L1 | Product requirements and adopted governance |
| L2 | Design, experience and plan |
| L3 | The definition of a change, in a pull request or change packet |
| L4 | Implementation and tests |

A small project can keep several levels in a single `intent.md`. Ownership follows the section's level. Requirements have IDs, origins and links to the vision. Observed and documented statements cite sources. Asked statements record a person's answer or adoption. Inferred statements stay flagged until reviewed.

A citation check confirms that the cited lines exist, not that they support the statement.

## Blessing and authority

A blessing is an authorized person's decision to put a section in force. Whether the text is right remains their judgment. The recorded blessing shows who gave it and is advisory. Drafts and unblessed edits can be reviewed as hints. The last blessed text stays in force until a replacement is blessed. A changed citation asks for review. A person can confirm the existing text against changed sources in the blessing workflow. A section can be left for later while other sections are blessed.

## Reading the proof card

The card names the commit it evaluated, shows the relevant blessed requirements and records what tagged tests reported. Read the acceptance item and test result together before deciding whether the test is adequate. Alpha.1 cards can also show rule refusals and decision requests.

| Card wording | What it tells you |
|---|---|
| `test passed on this commit` | Every tagged test ran and passed on the named commit. |
| `written in this change` | The tagged test came with the change. |
| `tag added here` | An existing test was newly tagged. |
| `coverage not confirmed` | Tagged results passed, but Tenet could not match every tagged test. |
| `not run` | Some tagged tests did not run. |
| `no test` | No test carries the item tag. |
| `no weakening detected` | Tenet's deletion and skip checks found no weakening. |
| `advisory` or `would have blocked` | The check reports the finding and leaves the next choice to you. |

## Adoption levels and rule modes

The adoption level describes your setup. The rule mode says what Tenet does with a finding: `observe` records it, `advise` says what would have blocked, and `enforce` blocks under the rule. Tenet 0.1.0 starts in `observe`. npm 0.2.0 adds rule modes and pull-request decisions. npm 0.3.0 adds signed evidence and separate test and signing jobs.

## What each result can tell you

| Class | Example |
|---|---|
| Checked by Tenet | Which named tests reported results on the commit and whether citations resolve. |
| For you to judge | Whether tests cover the intended behavior and whether to bless a draft. |
| Depends on your agent or host | Whether the host reads context, follows skills or restricts access. |
| Not done by Tenet's core | Running agents, dispatching work and running fleets. |

Factory routing is optional and deterministic. It selects a worker from `factory.yaml` by lane, role or complexity; the most specific matching rules win, and ties must name the same worker. An optional default applies when no rule matches. It does not run a worker: dispatch, triggers, scoring and comparison suites are not connected.

## Sources

- [PRD](../tenet/specs/prd.md)
- [UX specification](../tenet/specs/ux-spec.md)
- [Technical specification](../tenet/specs/tech-spec.md)
- [Tooling requirements](../tenet/specs/prd/tooling.md)
- [CI specification](../tenet/specs/tech-spec/ci.md)
