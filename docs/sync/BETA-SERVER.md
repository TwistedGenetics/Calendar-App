# Household server for the first beta (two people)

**Stream C (Sync), sprint 4.** This is a kit for the owner. **Nothing has been deployed, registered or signed up for.**

- **Recurring cost:** none, beyond the electricity of a machine you already have.
- **Owner approvals needed:** a free Tailscale account (an external service), and the always-on machine. See [HOSTING.md](HOSTING.md) for the other options and their terms (checked on 2 December 2026).

The kit is in `backend/beta/`:

| File | What it does |
| --- | --- |
| `synclife-server.sh` | Commands: `check`, `serve`, `backup`, `restore`, `daily`, `restart`, `install-launchd`, `install-systemd`. Works with the bash that macOS ships. |
| `server.env.example` | The settings file: paths, a host name and options. **No secrets.** |
| `launchd/*.plist` | macOS LaunchAgents: the server, and a daily job at 03:17. |
| `systemd/*` | The same as Linux user units, for a Raspberry Pi or other Linux machine. |

The kit is tested by `backend/tests/server-beta-kit.test.ts`. The test starts the real server through the script, backs it up, refuses a restore while the server runs, restores, and checks that devices then pull everything again.

## 0. What the beta looks like

```
 Jamie's phone ─┐                              always-on Mac at home
                ├── Tailscale (private, HTTPS) ──>  synclife-server.sh serve
 Sam's phone ───┘                                   node backend/server/main.ts --mode production
                                                    ~/SyncLife/synclife.db (+ daily backups)
```

- Only devices in your tailnet can reach the server. No router port is opened.
- TLS is a Let's Encrypt certificate for the Mac's tailnet name, from `tailscale cert`. The server terminates TLS itself.
- The apps talk to `https://<machine>.<tailnet>.ts.net:8787`.

## 1. What you need

- **The machine.** A Mac that stays on, with automatic login, or a Linux machine such as a Raspberry Pi.
  - **Node 22.13 or later:** from the [nodejs.org](https://nodejs.org) installer, or `brew install node@22`. Check with `node -v`.
  - git, and a copy of this repository.
- **Tailscale** ([pricing](https://tailscale.com/pricing?plan=personal)) on the server machine and on both phones. Your partner must be in the same tailnet: invite them as a user, or share only the server machine with them. That choice is yours; see Tailscale's documentation.
- **The apps built for your server address** (section 4).

## 2. One-time setup (exact commands)

Run these on the server machine, from the repository folder. Replace `synclife-home` and `example-tailnet` with your own names.

```sh
# 2.1 Code and dependencies (npm ci needs the internet once; it is free)
git clone <repository URL> ~/SyncLife/app        # or use an existing checkout
cd ~/SyncLife/app
npm ci

# 2.2 Data folders, owner-only
mkdir -p ~/SyncLife/tls ~/SyncLife/logs
chmod 700 ~/SyncLife ~/SyncLife/tls
```

### 2.3 Tailscale HTTPS certificate

1. In the Tailscale admin console, open **DNS**. Turn on **MagicDNS**, then under **HTTPS Certificates** choose **Enable HTTPS** ([Tailscale: enabling HTTPS](https://tailscale.com/kb/1153/enabling-https)).
   - Machine names are published in public Certificate Transparency logs, so give the server a neutral name such as `synclife-home`.
2. Find the machine's tailnet name and address:

   ```sh
   tailscale status            # the name: synclife-home.example-tailnet.ts.net
   tailscale ip -4             # the address: 100.x.y.z
   ```

   On a Mac with the Tailscale app, the command is `/Applications/Tailscale.app/Contents/MacOS/Tailscale` if `tailscale` is not on your PATH.
3. Get the certificate ([Tailscale CLI](https://tailscale.com/kb/1080/cli)). On Linux, prefix `sudo` and then `chown` the two files to your user.

   ```sh
   tailscale cert --cert-file ~/SyncLife/tls/server.crt --key-file ~/SyncLife/tls/server.key synclife-home.example-tailnet.ts.net
   chmod 600 ~/SyncLife/tls/server.key
   ```

   - If the Mac app cannot write to that folder, check Tailscale's macOS notes for where it can write.
   - Let's Encrypt certificates last **90 days**, and renewing them is your job. The daily job (section 3) runs `tailscale cert --min-validity=720h` and restarts the server when the certificate has changed.
   - The server reads the certificate at start, and refuses to start with an expired or mismatched one.

### 2.4 Settings

```sh
cp backend/beta/server.env.example ~/SyncLife/server.env
chmod 600 ~/SyncLife/server.env
open -e ~/SyncLife/server.env        # or any editor
```

Set these:

| Setting | Value |
| --- | --- |
| `SYNCLIFE_TAILSCALE_NAME` | The tailnet name from 2.3 |
| `SYNCLIFE_HOST` | The `100.x.y.z` address from 2.3. The server listens only on Tailscale. |
| `SYNCLIFE_PORT` | `8787` (default) |
| `SYNCLIFE_TLS_CERT`, `SYNCLIFE_TLS_KEY` | The two files from 2.3 |
| `SYNCLIFE_ALLOW_ORIGINS` | `capacitor://localhost https://localhost` (the iOS and Android apps), plus `app://synclife` for the desktop app (to be confirmed on a Mac) and the PWA's https address if you host one |
| `SYNCLIFE_NODE` | The full path of `node` if launchd cannot find it (Homebrew: `/opt/homebrew/bin/node`) |
| The commented lifetimes and retention | Leave them unset for the defaults (SESSIONS.md §1), or set the values you decide |

### 2.5 Check, then try it in the foreground

```sh
backend/beta/synclife-server.sh check     # prints the exact server command; starts nothing
backend/beta/synclife-server.sh serve     # Ctrl+C stops it
```

The server prints one JSON line with `"event":"listening"`. It also prints the effective sign-in lifetimes and retention. Any problem it prints is a refusal with exit status 2, for example a key file readable by others.

From a phone or laptop in the tailnet:

```sh
curl https://synclife-home.example-tailnet.ts.net:8787/v1/health
# {"ok":true,"value":{"status":"ok","protocol":1,"contractVersion":"0.3.0"}}
```

macOS asks once whether `node` may accept incoming connections: allow it.

### 2.6 Keep it running

**Mac** (a LaunchAgent: it starts at login and restarts if the server stops):

```sh
backend/beta/synclife-server.sh install-launchd
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.synclife.server.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.synclife.server.daily.plist
launchctl print gui/$(id -u)/com.synclife.server | grep state     # state = running
tail -f ~/SyncLife/logs/server.log
```

Mac settings to make "always on" true:
- The script runs the server under `caffeinate -i`, so the Mac does not idle-sleep while it runs.
- In System Settings, turn on automatic login and starting up after a power failure. Where these are depends on the macOS version: Users & Groups, and Energy or Battery.
- With FileVault on, macOS does not log in automatically. After a power cut the server stays down until someone logs in. The apps queue changes meanwhile.

**Linux** (systemd user units):

```sh
backend/beta/synclife-server.sh install-systemd
systemctl --user daemon-reload
systemctl --user enable --now synclife-server.service synclife-daily.timer
sudo loginctl enable-linger "$(id -un)"      # keep running when nobody is logged in
```

The install commands write files and print the commands to load them; they never load anything themselves. They refuse to overwrite an existing file.

### Other TLS set-ups

- **Your own certificate** (any name the phones resolve): set `SYNCLIFE_TLS_CERT` and `SYNCLIFE_TLS_KEY`, and leave `SYNCLIFE_TAILSCALE_NAME` empty. Renew it yourself and run `synclife-server.sh restart`.
- **A TLS proxy on the same machine:**
  - Settings: `SYNCLIFE_TRUSTED_PROXY=127.0.0.1`, no certificate settings, `SYNCLIFE_HOST=127.0.0.1`.
  - The proxy must send `X-Forwarded-Proto: https` and `X-Forwarded-For`. Otherwise every request is refused (`403 https_required`), which fails safe.
  - Tailscale Serve's page does not say that it sends `X-Forwarded-Proto` ([Tailscale Serve](https://tailscale.com/kb/1312/serve)). Use the certificate set-up above instead.

## 3. Backups, restore and the daily job

**Daily at 03:17** (launchd runs a missed job when the Mac wakes; the systemd timer catches up at boot), `synclife-server.sh daily` does four things:
1. Backs up the database: `~/SyncLife/backups/synclife-<UTC time>.db`, a consistent `VACUUM INTO` copy, mode 0600, checked with SQLite `quick_check`. The server keeps running.
2. Keeps the newest `SYNCLIFE_BACKUP_KEEP` copies (14 by default). It only ever deletes files with that exact name pattern.
3. Rotates `server.log` past 10 MB.
4. Renews the Tailscale certificate when fewer than 30 days remain, and restarts the server if the certificate changed.

**Take one now:** `backend/beta/synclife-server.sh backup`

**Copy backups off the machine**, for example to an encrypted external drive. They hold both calendars and the password hashes (scrypt). They hold no tokens: the server stores only hashes (see [SESSION-VERIFICATION.md](SESSION-VERIFICATION.md) (f)).

**Restore:**

```sh
launchctl bootout gui/$(id -u)/com.synclife.server          # Linux: systemctl --user stop synclife-server.service
backend/beta/synclife-server.sh restore ~/SyncLife/backups/synclife-20261215T031700Z.db
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.synclife.server.plist   # Linux: systemctl --user start synclife-server.service
```

- `restore` refuses while the server runs, and refuses a file that is not a readable SYNC LIFE database. Either way nothing is changed.
- It keeps the replaced files as `synclife.db.before-restore-<time>*`.
- It then **fences** the restored database (`main.ts fence`). Every cursor a device holds from before is expired, so each device pulls everything again and drops what the restored database no longer has.
- **Changes made after the backup are gone on every device.** Tell your partner.
- One or both of you may need to sign in again: a refresh token issued after the backup is unknown to the restored database.

**Schema upgrades back themselves up.** When a newer server first opens an older database, it writes `synclife.db.schema-v1-<time>.bak` (0600) before it changes anything (schema v2 in sprint 4). A newer database is never opened by an older server: it refuses to start, and you restore the `.bak` with `restore` above.

## 4. What the apps need at build time

Each app may only connect to the origins in its Content-Security-Policy. The household server's origin goes in at build time: lower-case `https://host:port`, with no path.

| App | How | Server's `SYNCLIFE_ALLOW_ORIGINS` must include |
| --- | --- | --- |
| iOS and Android (Capacitor) | `node --import tsx apps/mobile/scripts/build-web.ts --connect-src https://synclife-home.example-tailnet.ts.net:8787`. In the candidates workflow, set the repository variable **`SYNCLIFE_SERVER_ORIGIN`** to the same origin (a workflow run needs owner approval) | `capacitor://localhost` (iOS), `https://localhost` (Android) |
| PWA | `node --import tsx apps/web/scripts/build.ts --connect-src https://synclife-home.example-tailnet.ts.net:8787`, then host `apps/web/dist` at an https address (**not covered by this kit**) | That https address |
| Desktop (Electron, the DMG) | `node apps/desktop/scripts/build.mjs --connect-src https://synclife-home.example-tailnet.ts.net:8787` (Stream E, `a5129aa`): the origin goes into the CSP and the main process's request filter | `app://synclife` (Stream E's finding; **still to be confirmed on a Mac**: check `server.log` for `origin_not_allowed` at the first sign-in) |

## 5. Create the household and pair (in the app)

1. **You:** open the app, then:
   1. On "Sign in or create an account", under **Connect to**, choose **Household server**.
   2. Enter the server address `https://synclife-home.example-tailnet.ts.net:8787`.
   3. Choose **Create Account**: your name, e-mail and a password of at least 12 characters. Turn on **Stay signed in on this device**.
   4. On **Set up your household**, enter the household name and your work calendar.
   5. **Invite your partner** shows a code. It works once and expires (24 hours by default).
2. **Your partner:** with Tailscale on, enter the same server address, then **Create Account**, then **Join your partner** with the code and their work calendar.
3. Both of you now see three calendars: two work calendars and Family.
4. On the server, `backend/beta/synclife-server.sh check` shows `"users":2`.

If something goes wrong:
- **"Can't reach the server":** is Tailscale on? Is the address and port right? Was the app built with that origin (section 4)?
- **`origin_not_allowed`** in `server.log`: add the app's origin to `SYNCLIFE_ALLOW_ORIGINS`, then `synclife-server.sh restart`.

**Know before you start:**
- **There is no password reset yet** (an owner decision, because it needs e-mail sending). Use a password manager.
- A household never takes a third member, even after someone leaves. A person who loses their password would need a new household.

## 6. Upgrades

```sh
backend/beta/synclife-server.sh backup                    # 1. a fresh copy first
git fetch && git checkout <the commit the lead approves>  # 2. the new version
npm ci                                                    # 3. its dependencies
backend/beta/synclife-server.sh check                     # 4. settings still valid
backend/beta/synclife-server.sh restart                   # 5. launchd/systemd restart it
tail -n 5 ~/SyncLife/logs/server.log                      # 6. a "listening" line; a schema upgrade also leaves a .bak
```

**Rolling back:**
1. Stop the server.
2. `git checkout <previous commit>`, then `npm ci`.
3. `restore` the backup from step 1, or the schema `.bak`.
4. Start the server.

## 7. Stop it

| What | Command |
| --- | --- |
| Foreground run | Ctrl+C |
| Mac, until the next login | `launchctl bootout gui/$(id -u)/com.synclife.server` |
| Mac, for good | `launchctl disable gui/$(id -u)/com.synclife.server`, then the `bootout` above. Do the same for `com.synclife.server.daily`. To start again: `launchctl enable …`, then `launchctl bootstrap …` |
| Linux | `systemctl --user stop synclife-server.service`. Add `disable` (and the same for `synclife-daily.timer`) to keep it off |

While the server is down, the apps keep working from their own copy and queue changes. Those changes are sent when it is back.

## 8. Limits of this kit (for the owner and the lead)

- **One process per database.** Rate limits, the proof replay cache and realtime streams are in memory, and reset at restart.
- **PWA hosting is not included.** The desktop app's origin (`app://synclife`) has not been confirmed against a running server on a Mac (section 4).
- **Not tested on a real Mac or phone here.** The script, the launchd and systemd files and the restore path are tested on Linux in CI-like conditions only. That includes the property lists, which are parsed with Python's `plistlib`. `caffeinate`, `launchctl` and `tailscale cert` on macOS are not exercised by the tests. The first run on the Mac is the real test: start with `check`, then `serve` in the foreground.
- **No device test that "stay signed in" survives an app restart** in the real iOS or Android WebView (SESSION-VERIFICATION.md, gap G3). Check it during the beta: sign in, force-quit, reopen 20 minutes later.
