# Warp Factories mapping (non-normative)

This example maps the concepts of Warp Factories to Tenet's optional `factory.yaml`. It is not a requirement to use Warp, does not claim that Warp implements Tenet, and does not run a factory. Tenet validates and records the definition; an external platform executes it.

| Warp concept | Tenet mapping |
| --- | --- |
| Factory | The project-root `factory.yaml`; its raw-byte SHA-256 digest is recorded on runs |
| Worker and agent | A named `workers` entry with a role and agent definition |
| Model or harness | The worker's `model` or `harness`; neither is a named requirement |
| Routing | `routing.rules` selected by lane, role or complexity, with an optional default |
| Environment and identity | Named `environments` and `identities` referenced by a worker |
| Factory change | A `factory` packet with purpose `improvement`, `mandatory-replacement`, `containment` or `restoration` |

## Worked conformance claim

The following mapping is a worked **declaration conformance** claim: the definition validates against `kit/schemas/factory.json`. A `careful` builder selects `builder`; a `critic` role selects `critic`, including when the work lane is `careful`. The combined rule is more specific than the lane-only rule. This does not claim live platform execution, signing or dispatch.

```yaml
schema_version: 1
workers:
  builder:
    role: builder
    agent_definition: agents/builder.md
    model: example-model
    harness: example-harness
    environment: project
    identity: bot
    skills: [implement]
    tool_grants: [read]
  critic:
    role: critic
    agent_definition: agents/critic.md
    model: example-critic
routing:
  default: builder
  rules:
    - {lane: careful, worker: builder}
    - {role: critic, worker: critic}
    - {lane: careful, role: critic, worker: critic}
environments:
  project: {image: example/image}
identities:
  bot: {owner: example}
channels:
  decisions: {kind: pull-request}
critic_model_families: [example-family]
engine_adapter: example-adapter
```
