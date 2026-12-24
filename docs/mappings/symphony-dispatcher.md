# Symphony-style dispatcher mapping (non-normative)

This is an illustrative mapping from a Symphony-style dispatcher to Tenet's optional `factory.yaml`. It requires no named tool, makes no claim about a product implementation, and is not a dispatcher that Tenet runs.

| Dispatcher concept | Tenet mapping |
| --- | --- |
| Dispatcher configuration | Project-root `factory.yaml`, validated and hashed from original bytes |
| Worker declaration | Named `workers` entry, with role, agent definition, and model or harness |
| Routing decision | `routing.rules`; matching is by lane, role or complexity, not an external API |
| Environment and identity | Named `environments` and `identities`, referenced by worker |
| Trigger, scorer and comparison suite | Optional named declarations; Tenet validates their shape but does not execute them |
| Adapter | `engine_adapter`; a host or platform owns execution |

## Worked conformance claim

This definition validates against `kit/schemas/factory.json`: the `high` complexity selects `deep`, and unselected work falls back to `standard`. The conformance claim is for the mapping and schema only, not a live dispatcher or model.

```yaml
schema_version: 1
workers:
  standard:
    role: builder
    agent_definition: agents/builder.md
    harness: example-harness
    environment: project
  deep:
    role: builder
    agent_definition: agents/deep.md
    model: example-model
routing:
  default: standard
  rules:
    - {complexity: high, worker: deep}
environments:
  project: {image: example/image, setup: [example-setup], network_allowlist: []}
identities:
  bot: {owner: example}
triggers:
  manual: {kind: manual}
scorers:
  quality: {kind: example}
comparison_suites:
  baseline: {kind: example}
engine_adapter: example-adapter
```
