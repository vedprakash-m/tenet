# Start a new project

Use Node.js 22 or later and Git 2.40 or later. Start in an empty project directory.

The order of these commands matters: run `tenet init` before the repository's
first commit. `init` uses the no-commit state to identify a new project and writes
the starter `tenet/intent.md`. A repository that already has a commit is treated
as an existing project, so it is expected to draft its specifications through
`tenet onboard`.

<!-- tenet-quick-start:new-project -->
~~~sh
git init -b main
npm install --global @vedprakash-m/tenet@0.4.0
tenet init --yes
git add -A
git commit -m "Set up Tenet"
tenet check
~~~
<!-- /tenet-quick-start:new-project -->

The commands above set up a local, one-file specification ladder. After the
first commit, run `tenet onboard`, ask your coding agent to draft the
specifications from `.tenet/onboard/assignment.json`, and review the draft before
blessing it.

The release proof runs this same command block in a temporary repository. Pass a
locally packed candidate to prove the package instead of the published release:

~~~sh
npm run prove:quick-start -- --candidate ./vedprakash-m-tenet-0.4.0.tgz
~~~
