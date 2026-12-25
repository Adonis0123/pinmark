# Contributing

Bug reports and pull requests are welcome at <https://github.com/Adonis0123/pinmark/issues>.

## Set up

You need Node 22.18 or later and pnpm (the version is in `packageManager` of `package.json`;
`corepack enable` installs it).

```bash
pnpm install
pnpm dev         # builds the packages and opens the quick-start page
```

## Commands

| Command | What it does |
| --- | --- |
| `pnpm build` | Builds every package, the extension and the npm bundle. |
| `pnpm test` | Builds, then runs every test. |
| `pnpm lint` | ESLint in every package. |
| `pnpm typecheck` | `tsc --noEmit` in every package. Run it before you push. |
| `pnpm --filter @ua/core test` | The tests of one package. The packages build on each other, so run `pnpm build` once first. |

CI (`.github/workflows/ci.yml`) runs the build, `pnpm typecheck`, `pnpm lint` and every test on each
pull request and on each push to `main`.

## Layout

| Folder | Content |
| --- | --- |
| `packages/core` | Session model, geometry, redaction and plugin scheduling. No DOM and no dependencies; ESLint enforces both. |
| `packages/browser` | DOM hit testing, drawing the pictures, the IndexedDB store. |
| `packages/ui` | The canvas, the toolbar and the dialogs. |
| `packages/plugins-builtin` | Capture, context, storage and output plugins. |
| `packages/sdk` | The embeddable entry, and the README of the npm package. |
| `packages/pinmark` | The npm package `@adonis0123/pinmark`. It has no source of its own: it bundles `packages/sdk` and everything that needs into `dist`. |
| `apps/extension` | The Chrome MV3 extension, built with WXT. |
| `apps/demo` | The quick-start page and the acceptance page. |

The packages named `@ua/*` are private and never published. Only `packages/pinmark` goes to npm, so
its `package.json` must not name a workspace package: npm ships that file as it is.

## Style

- Follow the code around your change. Comments say why, not what.
- Text that users see exists in English and Chinese. `README.md` and `README.zh-CN.md` change
  together.

## Releasing

A release is a pushed tag. `.github/workflows/release.yml` publishes; after the first version nobody
runs `npm publish` by hand.

1. Set the same new version in `packages/pinmark/package.json` and `apps/extension/package.json`, and
   add a section `## <version> - <date>` to `CHANGELOG.md`. The READMEs name the version in the CDN
   address and in the zip file name.
2. Commit, push to `main` and wait until CI is green there.
3. Tag that commit and push only this tag:

   ```bash
   git tag v<version>
   git push origin refs/tags/v<version>
   ```

The workflow runs three jobs, one after the other:

| Job | What it does |
| --- | --- |
| `verify` | Stops unless the tag is `v` plus both versions and `CHANGELOG.md` has a section for the version. Then build, typecheck, lint and test. Last it runs `pnpm release:extension` and stops unless that wrote `pinmark-extension-<version>.zip`, so a zip that the last job could not find never leaves a version on npm without its release. |
| `publish` | Publishes `packages/pinmark` to npm with trusted publishing: npm accepts the identity of this workflow in the GitHub environment `npm`, so no token is stored, and the version gets provenance. A version that is on npm already is skipped. |
| `github-release` | Runs `pnpm release:extension` again and creates the GitHub Release with `pinmark-extension-<version>.zip` and the changelog section as its notes. A `0.x` version and a version with a suffix, such as `1.2.0-beta.1`, are marked as a pre-release. |

A job that failed can be run again from the Actions page. Do not move a tag that was pushed: fix the
problem and release the next patch version.

### One-time setup

npm attaches a trusted publisher only to a package that exists, so the first version is published by
hand: `npm publish --access public` in `packages/pinmark`. It builds the bundle first and copies the
README and the licence into the package. Pushing the tag of that version then only creates the GitHub
Release, because the workflow finds the version on npm.

Before the first tag that the workflow publishes itself:

1. On GitHub, create the environment `npm` (Settings → Environments) and allow only tags `v*` in it.
2. Link the package to the workflow. npm drops the link unless a workflow publishes through it within
   2 days, so do this right before that release:

   ```bash
   npx npm@11 trust github @adonis0123/pinmark --file release.yml --repo Adonis0123/pinmark --env npm --allow-publish
   ```

## The demo

The demo opens on the quick start (`/`); the acceptance page is `/acceptance.html`, and two of its sections need two more local origins: run `pnpm origins` in `apps/demo` next to `pnpm dev` (ports 4331 and 4332, Ctrl+C stops it).
