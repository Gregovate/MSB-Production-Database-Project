# Appliance PC Setup

> **Status:** Work in progress. This document is being built from the actual setup of the MSB Show PC. Only steps that have been verified on the machine should be promoted into the confirmed procedure.

## Purpose

This procedure documents how to build or rebuild a Windows 11 Pro PC that operates as a shared MSB appliance-style workstation, such as the Show PC.

The intended operating model is:

- one shared local Windows account;
- local administrator access;
- no Microsoft account dependency for Windows sign-in;
- automatic Windows logon after boot;
- automatic application startup after logon;
- no per-user permission model;
- normal Windows Update and security maintenance without using Microsoft cloud identity for the operator account.

## Security and Credential Rule

Do **not** place the Windows account password, recovery keys, API keys, or other credentials in this repository.

The Show PC is intentionally configured for unattended/shared operation. Physical access to the PC should therefore be treated as access to the logged-in appliance account.

---

## 1. Install Windows 11 Pro

Install or reset the PC with **Windows 11 Pro 64-bit**.

### Current OOBE behavior observed

During the current Windows 11 Pro cloud reinstall, Windows required progression through the network portion of OOBE.

The older `BypassNRO` registry method did **not** expose the expected offline/limited-setup option on this build and is not part of this confirmed procedure.

### Create the local appliance account

At the Microsoft account sign-in screen:

1. Open Command Prompt with:

   ```text
   Shift + F10
   ```

   On hardware where the function keys require it, use:

   ```text
   Fn + Shift + F10
   ```

2. Run:

   ```cmd
   start ms-cxh:localonly
   ```

3. The local-user creation dialog should open.

4. Create the local appliance account:

   ```text
   Light-O-Rama
   ```

5. Use a local password, but **do not record the password in this repository**.

6. Complete Windows setup using the local account. Do not convert the Windows sign-in to a Microsoft account.

> **Verified:** `start ms-cxh:localonly` successfully opened the local-account setup during the 2026 Show PC build.

---

## 2. Configure Automatic Logon

The Show PC must log in automatically after Windows boots so the show can recover without an operator entering credentials.

Use **Microsoft Sysinternals Autologon**.

### Choose the correct executable

The Sysinternals Autologon package contains multiple executables:

| File | Architecture | Use |
|---|---|---|
| `Autologon.exe` | 32-bit x86 | Older 32-bit Windows systems |
| `Autologon64.exe` | 64-bit x64 | **Use for the MSB Intel/AMD Windows 11 Show PC** |
| `Autologon64a.exe` | ARM64 | ARM-based Windows PCs |

For the MSB Show PC, run:

```text
Autologon64.exe
```

### Enable automatic logon

1. Run `Autologon64.exe` as Administrator.
2. Verify the username is:

   ```text
   Light-O-Rama
   ```

3. Verify the domain/computer field identifies the local PC.
4. Enter the local account password.
5. Click **Enable**.
6. Restart the PC.
7. Verify Windows boots directly to the `Light-O-Rama` desktop without prompting for credentials.

> **Verified on MSB-SHOW-PC2:** Sysinternals Autologon is working and the PC logs directly into the `Light-O-Rama` desktop after restart.

Sysinternals stores the automatic-logon password as an LSA secret rather than as a normal visible password value. An administrator with access to the computer can still recover it, so this mechanism should not be treated as protection against someone who already has administrative or physical access.

### Autologon recovery — 2026-12-13

**Incident:** Automatic sign-in failed after reboot. The actual hostname was verified as `MSB-SHOW-PC2` (hyphens, not an underscore). The local Light-O-Rama account remained enabled. All three selected Winlogon configuration values were blank before recovery. The cause of the missing settings is undetermined; the earlier documented hostname spelling is not proof that a rename caused the failure.

**Read-only diagnosis:** Open PowerShell as Administrator and run:

```powershell
# Confirm the actual computer name
hostname

# Inspect only non-secret automatic sign-in settings
Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon' |
    Select-Object AutoAdminLogon, DefaultUserName, DefaultDomainName

# Verify the local account
Get-LocalUser -Name 'Light-O-Rama' |
    Select-Object Name, Enabled, PasswordRequired, PasswordExpires
```

**Verified recovery procedure:**

1. Run [Microsoft Sysinternals Autologon](https://learn.microsoft.com/en-us/sysinternals/downloads/autologon) (`Autologon64.exe`) as Administrator.
2. Enter the local username, the actual computer name reported by hostname, and the existing local account password. Never record the password in documentation or command history.
3. Click **Enable**.
4. Repeat the Winlogon read-only check above. The verified result was AutoAdminLogon = 1, DefaultUserName = Light-O-Rama, DefaultDomainName = MSB-SHOW-PC2.
5. Outside active show operation, save work and restart normally.
6. Confirm automatic sign-in and normal startup. The operator confirmed automatic startup worked after this repair on 2026-12-13.

**Acceptance boundary:** Two consecutive successful restarts after repair are confirmed on 2026-12-13. The LOR Control Panel also opens automatically. Root-cause investigation remains pending. Verify the required show applications and remote access separately if not already checked. Do not disable security services or expose stored credentials to investigate this incident. If it recurs, preserve the read-only evidence before re-enabling Autologon; investigate relevant event logs and policy/configuration changes outside show hours.

### Sound Blaster Command automatic startup

**Required; installation and restart verification pending.**

While signed in as the local Light-O-Rama account:

1. Press Win+R, enter `shell:startup`, and click OK.
2. Create a new shortcut in the current user's Startup folder.
3. Set the shortcut target to:

   `"C:\Program Files (x86)\Creative\Sound Blaster Command\Creative.SBCommand.exe"`

4. Name the shortcut **Sound Blaster Command** and finish.
5. During a planned restart outside show operation, verify that both the LOR Control Panel and Sound Blaster Command open automatically. Confirm the broadcast audio output remains correct.

Do not create duplicate startup entries if the application already has an enabled startup mechanism.

### Temporarily bypass automatic logon

Hold **Shift** during startup/logon to bypass Autologon for that boot.

---

## 3. Confirmed Appliance Account Model

The target Windows account model is:

```text
Computer name:   MSB-SHOW-PC2
Local account:   Light-O-Rama
Account type:    Local Administrator
Microsoft login: None
Automatic login: Enabled
```

For Sysinternals Autologon on this local account, use the computer name as the Domain value:

```text
Username: Light-O-Rama
Domain:   MSB-SHOW-PC2
Password: <local account password>
```

Do not store the password in this repository.

---

## 4. Configure the Web Browser

The Show PC uses **Google Chrome** as the normal web browser.

### Install and pin Chrome

1. Unpin Microsoft Edge from the Windows taskbar.
2. Download and install Google Chrome.
3. Pin Google Chrome to the taskbar if desired.

### Set Chrome as the default browser

Open:

```text
Settings -> Apps -> Default apps -> Google Chrome
```

Select **Set default**.

For normal web browsing, verify these associations are assigned to Google Chrome:

```text
HTTP
HTTPS
.htm
.html
```

Do not blindly reassign every Edge-associated file type or protocol. Some entries are file viewers rather than browser defaults, and the Windows `microsoft-edge:` protocol explicitly launches Microsoft Edge.

Optional file types such as PDF, SVG, or XML may be assigned based on the operational preference for the Show PC; they are not required to make Chrome the default web browser.

### Chrome administrator profile

An administrator Chrome profile was added after Chrome installation so an MSB administrator can use browser-based management and setup tools when needed. This is separate from the Windows `Light-O-Rama` local appliance account and does not change the Windows sign-in model.

---

## 5. Install Google Drive for Desktop

1. Download and install **Google Drive for desktop**.
2. Sign in using the dedicated Show PC Google Workspace account:

   ```text
   showpc@sheboyganlights.org
   ```

3. Do not store the Google account password or recovery information in this repository.
4. Drive mapping and synchronization behavior will be documented after they are verified on the new PC.

---

## 6. Application Installation Source Rule

For this appliance PC, install Windows applications from the **official vendor website**, not from the Microsoft Store, unless this procedure explicitly documents an exception.

Reasons:

- the Show PC uses a local Windows account and should not depend on a Microsoft Store account;
- vendor installers are easier to reproduce during a rebuild;
- installers can be archived when a production-approved version must be preserved;
- vendor download pages make the source and version easier to document;
- Light-O-Rama is not distributed through the Microsoft Store.

Do not use third-party download sites.

---

## 7. Standard Setup Applications

These applications are part of the normal Show PC setup.

| Application | Official source | Setup note |
|---|---|---|
| Light-O-Rama ShowTime Sequencing Suite | [Light-O-Rama Software Downloads](https://store.lightorama.com/pages/download-software) | **Installed and verified working on MSB-SHOW-PC2.** Record the exact installed version and license level before final cutover. Do not change major versions merely because a newer release is available. |
| GIMP | [GIMP Downloads](https://www.gimp.org/downloads/) | Use the official Windows installer from GIMP.org rather than the Microsoft Store package. |
| Inkscape | [Inkscape Downloads](https://inkscape.org/release/) | Install the official Windows desktop version for SVG/vector graphics editing used by MSB. |
| Audacity | [Audacity for Windows](https://www.audacityteam.org/download/windows/) | Install the official standalone Windows x86_64 MSI directly from Audacity (**Download without MuseHub**). Use it only as a local audio editor for trimming, normalization/leveling, format conversion, and preparing timing-grid audio for Light-O-Rama. No Audacity cloud account, Audio.com workflow, MuseHub, or cloud storage is required. |
| draw.io Desktop | [draw.io Offline/Desktop](https://www.drawio.com/docs/manual/editor/offline/) | Install the standalone Windows desktop application so diagrams remain usable without Internet access. |
| CableIQ Reporter | [Fluke Networks Downloads](https://www.flukenetworks.com/support/downloads) | On the Fluke download page, locate **CableIQ Reporter Software V2.0** and the **64Bit USB Drivers for DTX, OptiFiber and CableIQ** if the tester requires them. Windows 11 operation must be verified on this PC because Fluke's current CableIQ Reporter description does not explicitly list Windows 11. |
| LinkIQ | [Fluke Networks LinkIQ Download](https://www.flukenetworks.com/findit/9828007) | Install the LinkIQ software from the official Fluke Networks download page. Verify Windows 11 operation and device connectivity on the Show PC after installation. |
| ExpertGPS | [ExpertGPS Download](https://www.expertgps.com/download.asp) | Install the Windows version from the official ExpertGPS site. Preserve existing license information outside the repository. |
| AnyDesk | [AnyDesk Download](https://anydesk.com/en/downloads/windows) | Install for remote support. Configure **Unattended Access** for the appliance PC and do not store the unattended-access password in this repository. Verify AnyDesk starts with Windows and remains reachable after a reboot. |
| ZeroTier | [ZeroTier Download](https://www.zerotier.com/download/) | Install the official Windows x86/x64 MSI and approve the ZeroTier network driver. Join only the approved MSB ZeroTier network(s). Record the assigned node/network identity outside this public setup document if it is sensitive. Verify ZeroTier reconnects automatically after reboot. |
| FreeFileSync | [FreeFileSync Download](https://freefilesync.org/download.php) | Install the official Windows build. This PC uses FreeFileSync for controlled synchronization between maintained Google Drive content and the local Show PC. The exact sync jobs, directions, exclusions, and conflict policy belong in the Music/Sequence migration workstream and must be reviewed before unattended synchronization is enabled. |

### Audacity Vamp plugins

Audacity also requires the **Queen Mary Vamp plugin set** for the MSB timing-grid workflow.

Official sources:

- [Vamp Plugins Download](https://www.vamp-plugins.org/download.html)
- [Queen Mary Vamp Plugins project](https://github.com/c4dm/qm-vamp-plugins)

The Queen Mary set provides audio-analysis plugins including beat/bar tracking, tempo estimation, note onset detection, key estimation, chromagram/constant-Q analysis, segmentation, and related feature extraction.

This is the plugin family referenced by the historical Nutcracker123 timing-grid instructions.

For current Windows/Audacity installations, place Vamp plugins in:

```text
C:\Program Files\Vamp Plugins\
```

Audacity's current plugin documentation identifies that as the Windows Vamp plugin location.

After installation:

1. Restart Audacity.
2. Open **Analyze** and verify the Queen Mary analysis plugins are available.
3. Confirm at minimum that the beat/bar or onset-analysis plugin needed for timing-grid creation is visible.
4. Do not install obsolete xLights/Nutcracker path-editing utilities merely to modify PATH unless current Audacity/Vamp loading actually requires it.

The old Nutcracker123 instructions are historical reference only; use current Audacity/Vamp plugin paths and current Windows builds.

---

### Standard application verification

After installation, verify each application launches under the automatic-logon `Light-O-Rama` account.

For Light-O-Rama, also record the installed version and license level after they are confirmed on the production setup.

---

## 8. Advanced Applications

These applications are installed when the Show PC will also be used for MSB engineering, repository maintenance, diagnostics, or controlled scripting.

### Visual Studio Code

Official source:

[Visual Studio Code](https://code.visualstudio.com/)

Install the **Windows x64 User Installer**.

> **Verified on MSB-SHOW-PC2:** VS Code `1.140.0` x64 is installed and available from the command line.

During installation:

- leave the normal installer options enabled;
- keep **Add to PATH** enabled;
- enabling **Open with Code** Explorer integration is useful but optional.

#### Git for repository work

VS Code requires Git when this PC will clone or maintain the MSB repository.

Official source:

[Git for Windows](https://git-scm.com/install/windows)

Install the **x64** build.

> **Verified on MSB-SHOW-PC2:** Git for Windows `2.56.0.windows.1` is installed, resolves normally from PowerShell after reboot, and `C:\\Program Files\\Git\\cmd` is present in the Machine PATH. Effective line-ending configuration is verified as `core.autocrlf=input` from `C:/Program Files/Git/etc/gitconfig`.

Use these installer selections for the MSB appliance PC:

| Git for Windows installer screen | Selection |
|---|---|
| Choosing the default editor used by Git | **Use Visual Studio Code as Git's default editor** |
| Adjusting the name of the initial branch in new repositories | **Override the default branch name for new repositories: `main`** |
| Adjusting the PATH environment | **Git from the command line and also from 3rd-party software** |
| Choosing the SSH executable | **Use bundled OpenSSH** |
| Choosing HTTPS transport backend | **Use the native Windows Secure Channel library** |
| Configuring the line ending conversions | **Checkout as-is, commit Unix-style line endings** |
| Configuring the terminal emulator to use with Git Bash | **Use MinTTY** |
| Choose the default behavior of `git pull` | **Only ever fast-forward** |
| Choose a credential helper | **Git Credential Manager** |
| Configuring extra options — file system caching | **Enable file system caching** |
| Configuring extra options — symbolic links | **Do not enable symbolic links** |

### Why these Git choices are used

- `main` matches the MSB repository's normal primary branch naming. This setting affects newly initialized repositories; clones keep the branch names supplied by the remote repository.
- **Git from the command line and also from 3rd-party software** makes Git available to VS Code, PowerShell, Command Prompt, and other approved tools.
- **Bundled OpenSSH** keeps Git's SSH implementation self-contained and avoids depending on a separately configured Windows OpenSSH installation.
- **Windows Secure Channel** uses the Windows certificate store and Windows-native TLS integration.
- **MinTTY** is retained as the normal Git Bash terminal; normal MSB work can still use PowerShell or the VS Code integrated terminal.
- **Only ever fast-forward** prevents `git pull` from silently creating a merge commit when local and remote history have diverged. A divergence must be handled deliberately.
- **Git Credential Manager** provides the supported credential helper for GitHub authentication.
- **File system caching** remains enabled for normal performance.
- **Symbolic links** remain disabled because the current MSB Windows workflow does not require them and enabling them introduces additional Windows privilege/developer-mode behavior.

### Verify Git command PATH

If `git` is not recognized after installation, first verify the executable exists:

```powershell
Test-Path "C:\Program Files\Git\cmd\git.exe"
& "C:\Program Files\Git\cmd\git.exe" --version
```

On MSB-SHOW-PC2 this is currently confirmed:

```text
C:\Program Files\Git\cmd\git.exe
git version 2.56.0.windows.1
```

Do not manually edit PATH until the persistent User and Machine PATH values have been checked.

On MSB-SHOW-PC2, the persistent Machine PATH was verified to contain:

```text
C:\Program Files\Git\cmd
```

Therefore no PATH repair is required. Close all existing PowerShell/Windows Terminal/VS Code processes and open a fresh shell so the process inherits the updated PATH. If a fresh shell still does not resolve `git`, reboot Windows and verify again.

### Line ending policy

The line-ending selection above corresponds to:

```text
core.autocrlf=input
```

The MSB repository contains both Windows PowerShell files (`.ps1`) and Unix shell files (`.sh`). The repository currently does not define a root `.gitattributes` or `.editorconfig` policy, so the appliance PC should avoid rewriting files to CRLF during checkout. This option preserves files as stored in the repository while normalizing any CRLF line endings to LF when committed.

After installation, verify:

```cmd
git config --global core.autocrlf
```

Expected result:

```text
input
```

### Python

Official source:

[Python for Windows](https://www.python.org/downloads/windows/)

The current MSB repository target for this appliance is **Python 3.13 x64**. Python 3.13.16 is the current maintenance release used as the setup target.

#### Python Install Manager

On MSB-SHOW-PC2, the Python Install Manager was installed from PowerShell with:

```powershell
winget install 9NQ7512CXL7T
```

The install manager updated itself to version **26.3**.

The first `py list` showed no runtimes. Running `py --version` with no runtime installed triggered the install manager's automatic-install behavior and installed **Python 3.14.8**. This is expected behavior for the current Python Install Manager when no runtime exists, but Python 3.14 is **not** the selected MSB repository runtime.

The current MSB target remains **Python 3.13 x64** because the repository includes `psycopg2-binary==2.9.10`, which publishes a Windows x64 wheel for CPython 3.13 but not CPython 3.14.

Correct the runtime before using Python for MSB repository work:

```powershell
py install 3.13
py list
```

> **Verified on MSB-SHOW-PC2:** Python 3.13.16 is installed and is the active/default runtime. `py --version` and `python --version` both return `Python 3.13.16`.

### Python command/path verification

> **Verified on MSB-SHOW-PC2:** Python command resolution is working through the Windows App Execution Aliases installed by the Python Install Manager. No manual Python PATH edit is required.

Verified command resolution:

```text
python.exe -> C:\Users\Light-O-Rama\AppData\Local\Microsoft\WindowsApps\python.exe
py.exe     -> C:\Users\Light-O-Rama\AppData\Local\Microsoft\WindowsApps\py.exe
```

Verified active runtime:

```text
Python 3.13.16
C:\Users\Light-O-Rama\AppData\Local\Python\pythoncore-3.13-64\python.exe
```

Verification commands:

```powershell
Get-Command python | Format-List Name,CommandType,Source,Path
Get-Command py | Format-List Name,CommandType,Source,Path
where.exe python
where.exe py
py -0p
```

Do **not** manually add the runtime directory to PATH. The Python Install Manager aliases are the intended command-entry points for this installation.

The unintended Python 3.14 runtime was removed so the appliance has one unambiguous MSB Python runtime.

Verified commands:

```powershell
py list
py --version
python --version
```

Confirmed result: Python 3.13.16.

Open a **new PowerShell window** after installation and verify:

```powershell
py list
py --version
python --version
where.exe py
where.exe python
```

If `py list` does not show a Python 3.13 runtime, install it explicitly:

```powershell
py install 3.13
```

Then run the Python Install Manager configuration check:

```powershell
py install --configure -y
```

Reopen PowerShell and repeat the verification commands.

Do not record Python as fully installed in this procedure until `python --version` and `py list` confirm the runtime actually in use.

### Verify Advanced Tool Installation

After VS Code, Git, and Python are installed, open a **new PowerShell window** and run:

```powershell
python --version
py list
git --version
code --version
git config --show-origin --get core.autocrlf
```

Expected Git line-ending result:

```text
input
```

The installer may store this setting at system scope, so a blank result from `git config --global core.autocrlf` alone does **not** prove the setting is missing. Use `--show-origin --get` to check the effective configuration.

> **Verified on MSB-SHOW-PC2:** `git config --show-origin --get core.autocrlf` returns `file:C:/Program Files/Git/etc/gitconfig input`.

Verified advanced-tool versions:

```text
Python 3.13.16
Git 2.56.0.windows.1
VS Code 1.140.0 x64
```

---

## 9. Configure Appliance Uptime and Windows Update

The Show PC is an appliance. During show operation, the computer must remain running continuously. The display may turn off when idle, but Windows must not put the computer to sleep or hibernate and must not force an unattended restart for Windows Update.

### Power and display settings

Open:

```text
Settings -> System -> Power & battery -> Screen, sleep, & hibernate timeouts
```

Configure:

```text
Turn my screen off after:          Allowed / operator preference
Make my device sleep after:        Never
```

> **Verified on MSB-SHOW-PC2:** the PC sleep timeout was changed to **Never**. The monitors are allowed to turn off when idle.

Disable hibernation from an elevated PowerShell or Command Prompt:

```powershell
powercfg /hibernate off
```

This prevents an unattended hibernation state and also removes Hybrid/Fast Startup behavior that depends on hibernation.

### Do not require credentials after display-off / resume

This appliance must return to the running desktop without requiring an operator password.

Open:

```text
Settings -> Accounts -> Sign-in options
```

Under the additional sign-in settings, set the option that controls when Windows requires sign-in after being away to:

```text
Never
```

Also check:

```text
Settings -> Personalization -> Lock screen -> Screen saver
```

Either use **None** for the screen saver or ensure **On resume, display logon screen** is not selected.

The monitors may power down; that must not lock the appliance session.

### Disable automatic Windows Update installation

Do **not** disable or stop the Windows Update service. Use the supported Windows policy so updates remain available for deliberate maintenance while the Show PC cannot update or restart itself unexpectedly.

Open:

```text
gpedit.msc
```

Navigate to:

```text
Computer Configuration
  -> Administrative Templates
  -> Windows Components
  -> Windows Update
  -> Manage end user experience
  -> Configure Automatic Updates
```

Set:

```text
Configure Automatic Updates: Disabled
```

On Windows 11 Pro, this disables automatic updating through Windows Update. Available updates must then be downloaded and installed manually from Windows Update.

Operational rule:

1. Do not install Windows updates during active show operation.
2. Perform updates only during a planned maintenance window.
3. Reboot after updates when required.
4. Verify Light-O-Rama, audio, E1.31 networking, USB/serial interfaces, Google Drive, and automatic logon before returning the PC to unattended show service.

### Microsoft Defender updates must remain enabled

Disabling automatic **Windows OS** updates does **not** mean disabling antivirus protection updates.

Microsoft Defender security intelligence/signature updates must remain current. If Windows reports **Virus protection is out of date**, update Defender immediately.

The current Defender signature update can be triggered from Windows Security or from an elevated PowerShell session:

```powershell
Update-MpSignature
```

Do not disable Microsoft Defender real-time protection or its security intelligence updates as part of the appliance update policy. The goal is to prevent an unexpected Windows feature/cumulative-update reboot during show operation, not to freeze malware definitions.

Defender security intelligence update settings under:

```text
Computer Configuration
  -> Administrative Templates
  -> Windows Components
  -> Microsoft Defender Antivirus
  -> Security Intelligence Updates
```

should remain **Not Configured** unless a deliberate update-source policy is later documented.

> **Verified on MSB-SHOW-PC2:** `Configure Automatic Updates` is set to **Disabled** in Local Group Policy. Windows OS updates are therefore operator-controlled for this appliance; Microsoft Defender security intelligence updates remain enabled.

---

## 10. Light-O-Rama Local Data Path

The production Light-O-Rama filesystem location is a **fixed compatibility requirement**:

```text
C:\LOR
```

Do not relocate the working show files to another root such as `C:\MSB`, a user-profile folder, Google Drive, or another drive letter. Existing LOR sequences, media references, scripts, and supporting tools may contain absolute paths that depend on `C:\LOR`.

### Synchronization rule

Google Drive is a synchronization/source location only. The running show must use the local `C:\LOR` tree.

The replacement for the former Allway Sync workflow must therefore preserve this contract:

```text
Google Drive source
        ↓
one-way / controlled synchronization
        ↓
C:\LOR
        ↓
Light-O-Rama production runtime
```

Before the 2026 show is built, synchronize the approved 2025 LOR data into `C:\LOR` while preserving the existing directory structure exactly.

Do not create a different top-level show-data directory.

The exact 2025-to-2026 folder/version transition inside `C:\LOR` must be based on the existing production directory structure and should not be invented during PC setup.

---

## 11. Migrate Show Sequences and Required Audio

The new Show PC must not inherit the entire historical LOR media library merely because older sequence folders exist.

### Fixed runtime paths

The production runtime remains under:

```text
C:\LOR
```

Current LOR folders include:

```text
C:\LOR\Audio
C:\LOR\Sequences
```

The Google Shared Drive contains a year-by-year Seasonal Files archive. Beginning with 2014, each show year maintains its own LOR tree under the pattern:

```text
G:\Shared drives\Seasonal Files\<YEAR>\LOR
```

Example:

```text
G:\Shared drives\Seasonal Files\2025\LOR\Sequences
```

The 2025 sequence folders have been copied to the new PC as the immediate starting point for the 2026 show build, but the historical archive spans multiple years and must be treated as a catalog source rather than copied wholesale to the appliance.

### Do not carry historical audio forward blindly

Older sequence folders include material from many prior years. A sequence from a prior year may not be directly reusable in the current show even when it uses the same audio track.

For the new PC:

1. Treat the selected 2025 production sequences as the immediate starting set for the 2026 build.
2. Treat the yearly `Seasonal Files\<YEAR>\LOR` trees as the historical source archive.
3. Inventory the annual LOR trees read-only so the catalog can reconstruct sequence, audio, and show-history relationships across years without copying the archive to the Show PC.
4. Determine which audio/media files the selected 2025/2026 working sequences actually reference, regardless of which archived year currently contains the source copy.
5. Produce a reviewable manifest before copying media.
6. Copy only the required audio/media files into `C:\LOR\Audio`.
7. Preserve the exact filenames expected by the LOR sequence files.
8. Verify every selected sequence opens and resolves its media while the PC is offline.
9. Build the 2026 show from the verified local baseline.

### Existing catalog project

An existing repository was located:

```text
Gregovate/MSB-Music-Sequence-Catalog
```

Its stated scope is to catalog songs, audio files, sequences, purchased RGB+ content, and show-playlist history.

As of this appliance migration, the repository is still largely a scaffold:

- the README defines the intended catalog;
- the data-model and ingestion-plan documents are empty placeholders;
- the audio/RGB+/LSS import scripts are placeholders and are not production tools.

Do not assume the existing catalog repository can currently perform the migration.

The immediate engineering task is to add a read-only sequence/media inventory workflow that can scan the annual Seasonal Files LOR archives, identify the media dependencies of the selected working sequence set, and generate a copy manifest without modifying source files.

---

## 12. Graphics Performance Requirement

The new Show PC was initially operated using the Core Ultra 5 225 integrated Intel Graphics.

During a large Light-O-Rama sequence, the operator observed severe UI/sequence lag. Task Manager showed approximately:

```text
Intel Graphics
3D utilization: ~86%
```

while the lag was occurring.

The prior Windows 10 Show PC used a discrete NVIDIA GeForce GT 710 and did not exhibit the same level of sequence-editing lag.

### Current conclusion

The integrated graphics configuration is **not accepted for the production Show PC**.

A subsequent large-sequence test escalated from lag to an operational hang: Light-O-Rama playback could not be stopped and the Windows UI stopped responding for minutes. This is a **failed performance/operability acceptance condition**. Do not use the large production sequence on integrated Intel graphics again except for controlled comparison testing after recovery.

A cross-machine comparison further isolates the problem: Greg's Yoga laptop performs better with the same large sequence while reading it from Google Drive across the LiteBeam/network path than MSB-SHOW-PC2 does with the sequence stored locally. This makes local disk or Google Drive throughput an implausible primary cause of the tower's severe lag and supports the graphics/rendering bottleneck diagnosis.

The Yoga laptop also provides better apparent display resolution/quality than the new tower in its current integrated-graphics configuration. The tower's dual-monitor setup is therefore not accepted until the discrete GPU is installed and both LG 27U421A-B monitors are retested from the graphics card outputs.

> **Procurement status:** MSI GeForce RTX 3050 LP 6G OC ordered for MSB-SHOW-PC2.

A discrete GPU is required before final Show PC acceptance. The permanent GPU must:

- be supported on Windows 11;
- fit the ThinkStation P2 Tower Gen 2 with the planned PCIe NIC and sound card;
- support both LG 27U421A-B monitors;
- provide enough graphics headroom for large Light-O-Rama sequence editing/playback;
- avoid unnecessary high-power gaming/workstation hardware.

The old GeForce GT 710 may be useful only as a temporary comparison/test device. It is not the preferred permanent GPU because NVIDIA ended normal Game Ready support for the Kepler generation and its final Windows 11 security-driver support is legacy.

After installing the permanent GPU, repeat the same large-sequence performance test and record GPU utilization and operator acceptance.

### PCIe slot plan for the current hardware

The P2 Tower Gen 2 provides:

```text
Slot 1: PCIe x16, full-height, double-width, 75 W
Slot 2: PCIe x1, full-height, half-length, 25 W
Slot 3: PCIe x16 physical / x4 electrical, full-height, half-length, 25 W
Slot 4: PCIe x1, full-height, half-length, 25 W
```

For the planned/installed Show PC cards, use:

```text
Slot 1: MSI GeForce RTX 3050 LP 6G OC
        - dual-slot card; physically occupies Slot 1 + Slot 2 rear-opening space
        - 70 W, no auxiliary PCIe power required

Slot 3: Intel I350-T4 quad-port Ethernet adapter
        - PCIe x4
        - single-slot
        - dedicated E1.31 expansion

Slot 4: Creative Sound BlasterX AE-5 Plus
        - PCIe x1
        - single-slot
        - dedicated broadcast audio
```

### Current rear-slot observation

A rear photo of MSB-SHOW-PC2 shows, from top to bottom:

```text
rear opening 1: dual USB-A bracket
rear opening 2: Sound Blaster AE-5 Plus
rear opening 3: USB-C bracket
rear opening 4: Intel I350-T4
```

Therefore the RTX 3050 is **not** a drop-in install in the current bracket arrangement.

Before installing the GPU:

1. remove the two optional rear USB brackets if necessary to free physical openings;
2. move the I350-T4 into the motherboard PCIe x4-capable Slot 3;
3. move the AE-5 Plus into PCIe x1 Slot 4;
4. install the RTX 3050 in Slot 1, allowing its dual-slot cooler/bracket to occupy the adjacent Slot 2 opening;
5. confirm no card or cable interferes with the GPU fans;
6. verify the NIC, audio card, and both displays after reboot.

The exact motherboard connector alignment should be verified with the side panel open before moving cards. Do not assume the current rear-opening order proves the current electrical slot assignment.

This arrangement is the intended end state because it preserves all three required expansion functions: discrete graphics, quad-port E1.31 networking, and dedicated audio.

---

## 13. Tasmota USB-to-Serial Programming Support

The Show PC is also used to flash Tasmota devices.

### Preserve Light-O-Rama COM assignments

Existing FTDI USB serial adapters for Light-O-Rama occupy COM3 through COM18. Do **not** renumber or remove those assignments merely to add a programming adapter.

Use COM20 for the Tasmota programming adapter when available.

### WCH CH340 programming adapter

The programming adapter currently reports:

```text
USB\VID_1A86&PID_7523
Manufacturer: WCH / wch.cn
Target COM port: COM20
```

This VID/PID identifies the WCH CH340 USB-to-serial family.

On the initial Windows 11 connection, Device Manager reported no bound driver:

```text
Driver Name: null
Driver Package ID: null
Driver Provider: null
```

Install the official WCH Windows driver:

[WCH CH340/CH341 Windows Driver — CH341SER.EXE](https://www.wch-ic.com/downloads/CH341SER_EXE.html)

The WCH package supports Windows 11 x64 and is the vendor driver for CH340/CH341 USB serial devices.

After installation:

1. unplug and reconnect the CH340 adapter;
2. open Device Manager -> Ports (COM & LPT);
3. verify it appears as `USB-SERIAL CH340`;
4. preserve COM3-COM18 for Light-O-Rama;
5. assign/retain COM20 for the CH340 when available;
6. verify the Tasmota flashing tool can open COM20 before relying on the adapter.

### Tasmota flashing method

The Show PC supports two flashing paths:

1. **Tasmotizer for the existing MSB ESP-02S/ESP8285 fixture** — preferred normal workflow. The Tasmota project still lists Tasmotizer for ESP82xx devices, and the Windows build is portable/no-install.
2. **esptool for diagnostics or scripted flashing** — use for read-only chip tests, troubleshooting, or controlled command-line flashing.
3. **Tasmota Web Installer** — alternate method for devices/adapters that work cleanly with the browser workflow or automatic reset. It is not the preferred method for the existing MSB manual-boot CH340 jig.

Official Tasmota flashing documentation:

[Tasmota Getting Started](https://tasmota.github.io/docs/Getting-Started/)

Official Web Installer:

[Tasmota Web Installer](https://tasmota.github.io/install/)

### Verified ESP-02S / CH340 fixture behavior

The existing homemade MSB flasher uses the WCH CH340 adapter on COM20 and manual programming-mode control.

A direct esptool test succeeded:

```text
Connected to ESP8266 on COM20
Chip type: ESP8285H16
MAC: 3c:e9:0e:ee:85:cd
Stub flasher running
```

This proves:

```text
Windows CH340 driver  PASS
COM20                 PASS
CH340 serial link     PASS
TX/RX wiring          PASS
ESP programming mode  PASS
```

The Tasmota Web Installer previously failed during bootloader synchronization with this fixture even though Chrome successfully paired with COM20. The fixture does not provide the DTR/RTS automatic-reset signaling commonly used by browser flashing workflows.

### Verified repeat-flash result

Using the same Show PC, COM20 CH340 adapter, and homemade ESP-02S fixture, multiple new modules were successfully flashed. One module repeatedly failed the read-only esptool bootloader test with `No serial data received`, while other modules passed and flashed normally. Treat that individual ESP-02S as suspect hardware rather than changing the known-good PC/driver/jig configuration.

For repeated ESP-02S production flashing, use Tasmotizer with the existing manual programming-mode procedure.

For this fixture, use manual bootloader mode and either Tasmotizer or esptool rather than changing the known-good wiring merely to satisfy the browser installer.

If using the Web Installer for a controlled retry, set flash speed to **115200 baud**, manually enter programming mode before connecting, and keep GPIO0 in the required programming state through erase/write.

Do not uninstall or clean up the existing FTDI COM-port assignments as part of this driver installation.

---

## 14. Remaining Setup Steps

The following items still need to be performed and verified on the new Show PC before they become part of the confirmed procedure:

- set and verify the final computer name;
- configure the normal MSB LAN interface;
- configure the dedicated E1.31 interface(s);
- verify E1.31 interfaces have no unintended default gateway;
- install and verify the dedicated broadcast audio device;
- configure both show monitors and verify identical supported refresh rates after final GPU/cabling is installed;
- verify recovery after loss of AC power;
- configure automatic startup of the required show applications;
- configure the Google Drive-to-`C:\\LOR` synchronization workflow;
- verify USB/serial controller interfaces and COM-port assignments;
- perform a complete reboot-to-ready test;
- perform an actual show-load test;
- document backup and recovery requirements.

Add each item to the confirmed procedure only after it has been tested on the actual appliance PC.
