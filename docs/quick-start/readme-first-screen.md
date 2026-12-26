# README first-screen draft

The candidate first screen below uses the same quick-start copy as the
`README.md` quick-start section. [Careful changes are an early preview: they have not run on a live project yet.](../status.md#shipped-by-release)
The qualifying-host stage also needs a person and a qualified host. The
automated proof reports these as pending; the reference runner is available.

## Quick start

You need Node.js 22+, Git 2.40+, and a coding agent. Install Tenet:

~~~sh
npm install --global @vedprakash-m/tenet@0.4.7
tenet --version
~~~

In an existing repository, preview and apply the setup, then take stock:

~~~sh
git switch -c tenet-setup
tenet init
git add -A
git commit -m "Set up Tenet"
tenet onboard --inventory-only
~~~

Tenet shows every setup write before applying it. Review the setup plan before
you confirm. Push the branch with `git push -u origin tenet-setup`, open a pull
request, and merge it before you draft. The last command only lists what the
repository holds; it drafts nothing. Then ask your agent to follow the installed
`tenet-draft-specs` skill, review every citation and conflict, then bless the
sections yourself. Never ask the agent to bless on your behalf.

For a new project, run the same `init` command before its first commit, then
commit the initialized project, or copy [the starter repository][starter]. If
a global install is unavailable, use the same version with
`npx -y @vedprakash-m/tenet@<version>`.

If the registry cannot be reached, rerun setup as `tenet init --offline`.
In an unattended terminal, add `--yes` as well.

The [quick-start journeys][quick-start] cover existing repositories, new
projects, existing CI, local settings, agent prompts, and packed candidates.
The candidate proof runs the shipped starter and all four temporary-repository
fixtures on Linux, macOS, and Windows. The automated proof does not run the
agent or the runner; those stages need a qualified host and a person.

[quick-start]: https://github.com/vedprakash-m/tenet/blob/main/docs/quick-start/README.md
[starter]: https://github.com/vedprakash-m/tenet/tree/main/examples/starter
