# Building on our own PC and Mac

Every push to `main` builds the Windows installer and the Mac disk image in GitHub
Actions and publishes them on the Releases page. Pull requests build and test too. The
jobs run on our own Windows PC and Mac ("self-hosted runners"), the same machines that
build CableZ:

- **The Mac**: tests, starting the draft release, the Mac disk image, and publishing the release.
- **The PC**: the Windows installer.

## One runner per repository

GitHub ties a self-hosted runner on a personal account to **one repository**. The
runners already set up for CableZ can't pick up NDIStreamZ jobs, so each machine needs a
second runner, in its own folder, registered to `offroadmediagroup/NDIStreamZ`. Both
runners can stay installed side by side; each runs one job at a time.

Until those runners exist, NDIStreamZ builds wait (up to a day) and then fail. To build
on GitHub's machines in the meantime, add these repository variables under
Settings > Secrets and variables > Actions > **Variables** (include the double quotes),
and delete them to go back to our own machines:

| Variable | Value for GitHub's machine |
| --- | --- |
| `WINDOWS_RUNS_ON` | `"windows-latest"` |
| `MAC_RUNS_ON` | `"macos-26"` |

## The Windows PC

Already set up for CableZ? Then Git for Windows and the GitHub CLI are installed and
nothing else is needed: Node.js and Electron are downloaded by the build itself.
Otherwise install **Git for Windows** (git-scm.com, which also provides the `bash` the
build's steps use) and the **GitHub CLI** (cli.github.com) first.

1. In this repository open Settings > Actions > Runners > New self-hosted runner and
   choose Windows, x64.
2. Make a new folder on a local drive, separate from CableZ's runner (for example
   `D:\actions-runner-ndistreamz`). Keep the path short.
3. In PowerShell, in that folder, paste the Download and Configure commands from the
   GitHub page. Give it a different name from the CableZ runner (for example
   `PC-NDIStreamZ`) and accept the default labels. Answer Y to run as a service, with your
   own Windows account.

## The Mac

An Apple Silicon Mac. Already set up for CableZ? Then the Xcode Command Line Tools and
`gh` are installed. Otherwise run `xcode-select --install`, install Homebrew (brew.sh),
then `brew install gh`.

1. In this repository open Settings > Actions > Runners > New self-hosted runner and
   choose macOS, ARM64.
2. Make a new folder on the Mac's own disk, separate from CableZ's runner (for example
   `~/actions-runner-ndistreamz`), and paste the Download and Configure commands in
   Terminal there. Give it a different name (for example `Mac-NDIStreamZ`) and accept the
   default labels.
3. Still in that folder, run `./svc.sh install` and then `./svc.sh start`.

Each job first checks that its machine has the tools it needs and names anything missing.
