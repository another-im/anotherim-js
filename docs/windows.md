# Windows: signing and the installer

How the Windows build is signed and what its installer asks. The build
itself is `make docker-windows` (docs/building.md); everything here
happens inside that image.

## The installer's finish page

The NSIS installer is tauri's own template with one addition: under its
"Launch another.im now" and desktop shortcut boxes, a "Start with Windows"
box. Ticked, it writes the same `Run` value that Settings' "Start with the
system" writes (`src-tauri/src/autostart_run.rs`: named
`im.another.messenger`, the exe quoted, `--background`) and clears Task
Manager's "disabled" mark; unticked, it removes both and leaves the
`AutostartOff` mark, which the app takes as the setting turned off. It
is unticked on a first install, and on an update ticked only while the app
already starts with Windows (the `Run` value names this exe), so the
installer never turns the start at login on by itself (the owner,
2026-11-25). A silent (`/S`) or passive (`/P`) install has no finish page
and leaves the setting alone; the app never turns it on by default either.
The template is the image's copy from the tauri-bundler crate the CLI
locks; `docker/tauri-windows.sh` adds the hooks from
`src-tauri/windows/hooks.nsh` around its finish page and stops the build
if that page has moved.

## The uninstaller's box

An uninstall the person starts asks "Delete messages and keys too" (en, ru, uk,
et, es by the Windows display language), unticked. Ticked, the uninstaller runs
`anotherim.exe --uninstall-data` before the app's files go
(`src-tauri/src/uninstall.rs`): the store with every profile's, the app's
settings, caches, webview data and logs, and the credentials that open those
stores. A folder that is a link or a junction is left and named, never followed.
Saved files, other clients' folders under `libtacky` and a store in a directory
given by hand stay.

An update never asks and never deletes: the box is hidden where the uninstaller
runs in place (a newer `setup.exe` "uninstalling first") or with `/UPDATE`, and
`/S` and `/P` show no page. `docker/test-windows-uninstall.sh` runs each way
under a wine with 32-bit programs.

## Signing

Without a signature, every release is a new, unknown file to Windows:
SmartScreen shows "Windows protected your PC" until the person clicks
"More info" and then "Run anyway". On Windows 11 with Smart App Control on,
an unsigned app does not start at all. Defender may also quarantine
unsigned DLLs. Each release starts again from zero, because SmartScreen's
reputation for an unsigned file is tied to that file's hash.

`make docker-windows` signs when one of the two services below is
configured, and otherwise builds unsigned and says so loudly
(`==> NOT SIGNED`). The variables are passed into the container by name
(`docker/run.sh`), so their values never appear on a command line. With a
service configured, tauri calls `docker/windows-sign.sh` for every file it
signs: `anotherim.exe`, the DLLs beside it, the NSIS plugins, the
uninstaller and the `setup.exe`. The build fails unless the exe and the
`setup.exe` come out signed. The portable zip carries the same signed exe.
`docker/test-windows-sign.sh` (run by `make windows-smoke`) tests the
script against stand-ins of both services.

A signed build is not byte-for-byte reproducible: the signature carries a
timestamp from the service's time-stamping authority. Rebuilding from the
same commit gives the same files apart from the signature.

### Option 1: Azure Trusted Signing (Microsoft)

Microsoft's managed signing service. The key lives in Microsoft's HSM and
the certificates are short-lived (renewed daily, valid for three days), so
every signature is timestamped (`http://timestamp.acs.microsoft.com`) and
stays valid after the certificate expires.

What to buy and register:

1. An Azure subscription (pay-as-you-go is enough).
2. A Trusted Signing account in it. The Basic tier was 9.99 USD a month
   for 5,000 signatures when this was written; a release signs about ten
   files.
3. Identity validation for a public-trust certificate profile. Microsoft
   validates an organisation (registered company, its tax ID, and a
   history it can verify) or, in the countries where it offers that, an
   individual developer. Check which applies on Microsoft's current
   Trusted Signing page before paying: when this was written,
   individual validation was available only in some countries, and
   organisations needed a few years of verifiable history.
4. A certificate profile (Public Trust) in the account.
5. Credentials for the build: an app registration (service principal)
   with the role "Trusted Signing Certificate Profile Signer" on the
   account, or an access token from `az account get-access-token
   --resource https://codesigning.azure.net`.

Variables for `make docker-windows`:

| Variable | Example |
| --- | --- |
| `AZURE_TRUSTED_SIGNING_ENDPOINT` | `https://weu.codesigning.azure.net` (the account's region) |
| `AZURE_TRUSTED_SIGNING_ACCOUNT` | the account's name |
| `AZURE_TRUSTED_SIGNING_PROFILE` | the certificate profile's name |
| `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET` | the app registration |
| `AZURE_ACCESS_TOKEN` | instead of the three above, a token valid for the build (one hour) |

Microsoft's own tool for this is `signtool.exe` with the Trusted Signing
dlib, which runs only on Windows. This build runs on Linux, so
`docker/windows-sign.sh` uses jsign (in the image, pinned by checksum),
which talks to the same service: its `TRUSTEDSIGNING` key store, SHA-256,
RFC 3161 timestamps from Microsoft's authority. The token is passed to
jsign through its environment, not its command line.

SmartScreen: the certificate names the validated identity (the company or
the person), and SmartScreen's reputation attaches to that identity rather
than to each file, so it carries over from release to release and across
the daily certificate renewals. A brand-new identity can still see
warnings until enough people have run its files; after that, new releases
install without the warning. Smart App Control accepts the signed app.

### Option 2: SignPath

A signing service with the key in SignPath's HSM. Two ways to use it:

- **SignPath Foundation (free for open source).** The Foundation signs
  with its own certificate, so Windows names "SignPath Foundation" as the
  publisher, not another.im. It asks for an OSI-approved licence (the MPL
  2.0 is one), a public repository, and builds from a CI system it can
  verify the origin of (GitHub Actions, GitLab CI, AppVeyor, Azure DevOps
  and a few others when this was written). Our own forge's build is not one
  of those, so this route needs the release build moved to a supported CI,
  or SignPath's agreement otherwise. Every release-signing request waits for
  a project member's manual approval in SignPath's web interface.
- **A paid SignPath plan.** Our own certificate (an OV or EV code signing
  certificate bought from a CA and kept in SignPath's HSM), requests from
  any build host, approval rules of our choosing.

What to set up in SignPath: an organisation, a project (`another-im`),
a signing policy (`release-signing`, and `test-signing` for test builds),
an artifact configuration that accepts a single PE file (`.exe` or
`.dll`), and a CI user with an API token that may submit to the policy.

Variables for `make docker-windows`:

| Variable | Example |
| --- | --- |
| `SIGNPATH_API_TOKEN` | the CI user's API token |
| `SIGNPATH_ORGANIZATION_ID` | the organisation's id (a GUID) |
| `SIGNPATH_PROJECT_SLUG` | `another-im` |
| `SIGNPATH_SIGNING_POLICY_SLUG` | `release-signing` |
| `SIGNPATH_ARTIFACT_CONFIGURATION_SLUG` | optional: the single-PE configuration, if not the project's default |
| `SIGNPATH_WAIT` | optional: seconds to wait for each file (600), longer with manual approval |

Each file is one signing request: uploaded, waited for, and the signed
file downloaded over the original. About ten requests make one release,
so a policy with manual approval means ten approvals per release.

SmartScreen: with the Foundation's certificate, the reputation is the
Foundation's, which is shared by many projects and is usually already
established, so warnings are rare from the start; the publisher shown is
the Foundation. With our own OV certificate, reputation builds up over
time for our name, as with any new publisher. Microsoft stopped giving EV
certificates instant SmartScreen reputation in 2024, so an EV certificate
now behaves like an OV one there.

### Which to choose

- Trusted Signing is the cheapest way to have **another.im's own name** on
  the signature, works from this Linux build as it is, and needs no
  per-release approval. Its limit is the identity validation.
- SignPath Foundation costs nothing but shows the Foundation's name and
  needs a supported CI and manual approvals.
- Without either, the warning stays, and Smart App Control blocks the app.

## What cannot be checked here

The build host has no Windows: the finish page, the `Run` value it
writes, the signatures in Windows' own view (file properties, SmartScreen,
Smart App Control) are for the Windows tester's checklist.
