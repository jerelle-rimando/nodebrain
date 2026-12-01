# Releasing NodeBrain

Releases are built on this machine and uploaded to GitHub by hand. The `Build` workflow runs when a tag is pushed, but it doesn't publish anything, so don't wait for it.

Replace `X.Y.Z` below with the new version, e.g. `0.6.0`.

## 1. Fetch tags

```bash
git fetch --tags origin
git describe --tags
```

Tags are created on GitHub when a release is published (step 9), so a local clone doesn't have the newest ones until it fetches. Without this, `git describe` and `git log vX.Y.Z..main` read from an older release.

## 2. Bump the version

The root `package.json` is the only version that matters. The installer names, `latest.yml`, and the version in the app's header all come from it. Leave the `1.0.0` versions in `backend/`, `frontend/`, `shared/` and `telemetry-worker/` alone; nothing reads them.

- `package.json`: `"version": "X.Y.Z"`
- `package-lock.json`: the two `"version"` fields at the top
- `backend/package-lock.json`: the `"version"` under `"..": {`
- `README.md`: the two file names under **Installation (Recommended)**
- `SECURITY.md`: the **Supported Versions** row, when the minor version changes

## 3. Update the CHANGELOG

Add a `## X.Y.Z (YYYY-MM-DD)` entry to the top of `CHANGELOG.md`, or replace `(unreleased)` on one that's already there with the date. Write it for someone who uses the app: what they'll notice, grouped by what they do (recording, running workflows, setup…). No commit hashes, file names or internal terms.

The GitHub release body is written from the same material: a few plain paragraphs, no headings.

## 4. Commit and check the tree is clean

```bash
git status --short
```

This must print nothing before you build. Everything under `electron/wizard/`, `electron/splash/` and `electron/assets/` is packaged as it is on disk, so an uncommitted edit there ships in the installer.

## 5. Build

```bash
rm -rf dist-electron
npm run install:all
npm run dist
```

Deleting `dist-electron` first makes sure nothing from an earlier build is uploaded by mistake. When it finishes, `dist-electron/latest.yml` should say `version: X.Y.Z` and `path: NodeBrain-Setup-X.Y.Z.exe`.

## 6. Create the release as a draft

On GitHub, go to **Releases → Draft a new release**:

- Tag: `vX.Y.Z` (new tag, target `main`). Check the spelling: `v.0.3.2` exists because of a typo.
- Title: `NodeBrain vX.Y.Z`
- Body: the release notes from step 3
- Leave **Set as a pre-release** unticked. A pre-release is never "latest", so the website button and auto-update would both stay on the old version.

Save it as a draft.

## 7. Upload the four build files

From `dist-electron/`:

- `latest.yml`, which auto-update reads (without it, installed copies never update)
- `NodeBrain-Setup-X.Y.Z.exe`, the installer
- `NodeBrain-Setup-X.Y.Z.exe.blockmap`, used by auto-update to download only what changed
- `NodeBrain-X.Y.Z-portable.exe`, the portable app

## 8. Upload a second copy of the installer named `NodeBrain-Setup.exe`

**This step is required.** nodebrain.tech's download button links to

```
https://github.com/jerelle-rimando/nodebrain/releases/latest/download/NodeBrain-Setup.exe
```

which only exists if the latest release has an asset with exactly that name. Without it, the button returns 404.

```bash
mkdir -p release-upload
cp dist-electron/NodeBrain-Setup-X.Y.Z.exe release-upload/NodeBrain-Setup.exe
```

Upload `release-upload/NodeBrain-Setup.exe` to the same draft, then delete the `release-upload` folder. Don't rename the versioned installer instead: `latest.yml` points at `NodeBrain-Setup-X.Y.Z.exe`, and auto-update fails without it.

## 9. Publish

Press **Publish release**. **Publishing is what creates the `vX.Y.Z` tag** on GitHub; don't create or push the tag yourself beforehand. The tag then starts the `Build` workflow, which doesn't affect the release.

## 10. Check it

```bash
git fetch --tags origin
curl -sIL https://github.com/jerelle-rimando/nodebrain/releases/latest/download/NodeBrain-Setup.exe | grep -iE "^HTTP|content-length"
curl -sL https://github.com/jerelle-rimando/nodebrain/releases/latest/download/latest.yml
```

The download should end in `200` with the installer's size, and `latest.yml` should show `version: X.Y.Z`.

Then update the version shown on nodebrain.tech ("vX.Y.Z beta"). That site isn't in this repository.
