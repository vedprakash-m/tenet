# Release and install

> **0.4.0.** This page describes CP-0024 release and install behavior. The live real-sandbox careful-lane proof remains pending under L-0061 decision 4.

## Release package pair

The v0.4.0 tag and release metadata exist. The release process packs matching core and reference-runner packages from the same tested source, pins the runner to the exact core version and verifies that both artifacts contain the applicable licence materials. Package availability on every npm registry view is not confirmed here.

The matching pair is validated together in an empty temporary project. The checks include:

- the runner CLI version matches the core package version;
- the runner dependency list contains only the exact matching core package;
- the packed file lists match the package manifests;
- the starter lock package, version, tarball integrity and `kit_sha256` match the tested pair;
- reused registry publications are accepted only after npm provenance verification;
- published registry digests match the tested tarballs.

The core and runner are not a peer-bundle fallback: an unavailable match is a package mismatch, not a substitute install.

## Install the matching pair

When installing a released candidate, keep the core and runner candidates paired:

~~~sh
npm install --global ./vedprakash-m-tenet-<version>.tgz
npm install --global ./vedprakash-m-tenet-runner-<version>.tgz
tenet --version
tenet-runner --version
~~~

The two versions must match. Check the release digests before promotion or installation. Dependencies still come from the configured registry or mirror.

## Partial publication

The release process reconciles partial publication by version and digest. A partial publication is not a complete release:

- keep the partially published version distinguishable from the matching pair;
- compare registry digests with the tarballs and starter package/version/integrity pins;
- do not promote a reused publication unless npm provenance is verified for the exact package and integrity;
- do not promote stale or mismatched packages;
- complete or withdraw the publication as a release operation.

The package build gate is separate from the announcement and evidence. Pilot completion, a changed release criterion and a licensing decision do not complete a package build by themselves.
