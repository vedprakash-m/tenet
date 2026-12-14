# README first-screen draft

> **Draft.** This copy tracks CP-0013 and remains draft until CP-0013 merges.

The candidate first screen below uses the same quick-start copy as the
`README.md` quick-start section. The careful-change and qualifying-host
portions of the complete journey remain pending until CP-0055 provides the
required runner and the host is qualified.

## Quick start

You need Node.js 22+, Git 2.40+, and a coding agent. Install Tenet:

~~~sh
npm install --global @vedprakash-m/tenet
tenet --version
~~~

In an existing repository, preview and apply the setup, then take stock:

~~~sh
tenet init
tenet onboard --inventory-only
~~~

Tenet shows every setup write before applying it. Review the setup plan, commit
it on a branch, and open a pull request. Ask your agent to follow the installed
`tenet-draft-specs` skill, review every citation and conflict, then bless the
sections yourself. Never ask the agent to bless on your behalf.

For a new project, create its first commit and use the same `init` command, or
copy [the starter repository][starter]. If a global install is unavailable,
use the same version with `npx -y @vedprakash-m/tenet@<version>`.

The [quick-start journeys][quick-start] cover existing repositories, new
projects, existing CI, local settings, agent prompts, and packed candidates.
The candidate proof runs the shipped starter and all four temporary-repository
fixtures on Linux, macOS, and Windows. Runner and qualifying-host steps remain
explicitly pending until CP-0055 lands and the host is qualified.

[quick-start]: https://github.com/vedprakash-m/tenet/blob/main/docs/quick-start/README.md
[starter]: https://github.com/vedprakash-m/tenet/tree/main/examples/starter
