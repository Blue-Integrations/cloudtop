# Releasing Cloudtop

## Version policy

Cloudtop uses SemVer. `package.json` is the authoritative application version. A stable tag has the form `vX.Y.Z`; a release candidate has the form `vX.Y.Z-rc.N`, where `N` starts at 1 and has no leading zero. The tag's `X.Y.Z` must exactly match `package.json`. The release workflow does not change versions or choose the first published version.

Stable image tags omit the `v`: `X.Y.Z`, `X.Y`, `X`, and `latest`. A release candidate publishes only its exact prerelease tag, such as `1.2.3-rc.1`. It never updates a stable alias or `latest`. Stable promotion is serialized and compares against published stable Releases: `latest` advances only for the highest stable version globally, the major alias advances only for the highest version in that major series, and the major.minor alias advances only for the highest patch in that minor series. Each alias promoted by a release points to that release's verified AMD64 digest. Exact version publication is independent of alias promotion, so release jobs do not queue behind a single global publisher. Publishers for the same exact version serialize to prevent concurrent first publication of one immutable version tag.

## Workflow

Pushing a `v*` tag starts `.github/workflows/release.yml`. It validates the tag against `package.json`, runs the current Node and Python regression checks, builds and runs the existing container smoke harness on Linux/AMD64, then builds and publishes a Linux/AMD64 GHCR image. The workflow creates a stable GitHub Release or an RC prerelease, adds OCI source/version/revision labels and annotations, enables BuildKit provenance and publishes a GitHub artifact attestation for the image digest. An existing exact version tag is reused only after its Linux/AMD64 platform descriptor and all three expected OCI annotations match the intended source, version and tagged revision; mismatches fail the release without overwriting the tag.

## Operator release commands

First merge the code and any approved `package.json` version update to `main`. Choose a version approved by the project owner; do not use these examples to select the first public version. Check that the checkout is clean and the package version matches the intended tag:

```sh
git switch main
git pull --ff-only origin main
npm pkg get version
```

For a stable release, replace `X.Y.Z` below with the approved package version:

```sh
VERSION=X.Y.Z
test "$(node -p "require('./package.json').version")" = "$VERSION"
git tag -a "v$VERSION" -m "Cloudtop v$VERSION"
git push origin "v$VERSION"
```

For an RC, the package version still matches the core `X.Y.Z` and `N` is an approved positive sequence number:

```sh
VERSION=X.Y.Z-rc.N
test "$(node -p "require('./package.json').version")" = "${VERSION%%-rc.*}"
git tag -a "v$VERSION" -m "Cloudtop v$VERSION"
git push origin "v$VERSION"
```

These commands push only the release tag. Do not reuse a published tag for a different commit or version. The workflow is triggered by the pushed tag and performs validation before any publication.

## Image installation and upgrade

The published image name is `ghcr.io/blue-integrations/cloudtop`. Stable tags are:

| Release | Image tags |
| --- | --- |
| Stable `v1.2.3` | `1.2.3`, `1.2`, `1`, `latest` |
| RC `v1.2.3-rc.1` | `1.2.3-rc.1` only |

Once a release has actually been published, set the exact image and pull policy in the deployment `.env` file:

```dotenv
CLOUDTOP_IMAGE=ghcr.io/blue-integrations/cloudtop:1.2.3
CLOUDTOP_PULL_POLICY=always
```

Keep the existing protected `deploy/config/env` and `deploy/config/agents.json` files in place. If agent key administration is enabled, the live registry is `deploy/data/agents.json`; keep `compose.admin.yaml` active and see [agent key administration](admin.md#rollback). Both must be owned by UID/GID 10001:10001 and mode 0600 so the container user can read them. Pull and start the selected image:

```sh
docker compose pull
docker compose up -d
docker compose ps
```

Local development retains the default `cloudtop:local` image and `build` pull policy. The published deployment pulls the exact selected GHCR version and does not need a local source build.

## Verification

Before using a release, verify the tag workflow has passed validation, publication and (for stable releases) alias promotion. The workflow summary reports the image digest. Inspect the exact tag and aliases with `docker buildx imagetools inspect ghcr.io/blue-integrations/cloudtop:1.2.3` and confirm the image reports `linux/amd64` and the expected OCI source, version and revision annotations. For supply chain verification, use `gh attestation verify` against the image digest and this repository's owner. On the deployment host, confirm Compose reports the service healthy and test the authenticated `/api/health` endpoint.

For reproducible deployment and rollback, prefer exact version tags or digest references over `latest`. Before an upgrade, record the current tag or digest. To roll back, restore that value in `.env`, then run `docker compose pull && docker compose up -d`.

## Failed release recovery

- If validation fails, fix the cause in a new commit and create a new version/tag after review. Do not retarget or force-update the failed tag.
- If image publication succeeds but Release creation or alias promotion fails, inspect the workflow logs and GHCR digest first. Rerunning reuses an existing version image after verifying its Linux/AMD64 descriptor and expected OCI source, version and revision; it does not rebuild or overwrite that exact image tag. RCs still receive no stable aliases, stable promotion is serialized and SemVer guarded, and an existing GitHub Release is left in place.
- If an exact version image exists with a wrong digest, missing AMD64 descriptor or mismatched OCI metadata, the workflow fails closed without overwriting it. Investigate the registry entry and use a new patch or prerelease number if a corrected image is needed.
- If the Release exists but the stable aliases have not moved, rerun the workflow for the same tag after confirming its version is still the newest stable release. The workflow will promote aliases from the tagged image digest.
- Never delete or repoint a published stable tag to repair an image. Record the recovery in the changelog and use a new version when image contents must change.

## Repository and registry permissions

The workflow uses the native `GITHUB_TOKEN`; no GHCR password or external publishing token is required. The repository or organization must allow GitHub Actions to create/update packages with `GITHUB_TOKEN`. The publish job grants only `contents: write`, `packages: write`, `id-token: write`, `attestations: write`, and `artifact-metadata: write` (for the attestation's artifact storage record); the validation job has the default read-only token. A repository administrator must allow workflow write permissions and package creation under the organization policy. The account pushing a release tag needs repository write access and permission to create releases. A package administrator may need to set the new GHCR package's visibility to public once before unauthenticated users can pull it; private installations need a user or machine token with `read:packages`.
