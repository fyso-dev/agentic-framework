// Windows: the app prepares the computer itself. Every environment runs inside a WSL2
// distribution of its own, `Fyso`, imported from Ubuntu's official WSL image (pinned below)
// with `wsl --import`, so a distribution the person already uses is never touched, no one
// opens a terminal to create a user, and `wsl --unregister Fyso` removes it cleanly.
//
// What needs administrator rights is only installing WSL itself (once, then a restart). That
// step runs a fixed script built here, never text from a download or from the person.
// Everything else runs as the person: the download, the import, and the setup inside the
// distribution as its root user.
//
// Decisions never parse wsl.exe's localized messages: they use exit codes, the distribution
// names `wsl --list --quiet` prints, and the error code WSL prints after its message, which is
// built from non-localized names (`Wsl/Service/.../HCS_E_HYPERV_NOT_INSTALLED`, or a hex code).
import type { Pinned } from "./download.ts";

/** The distribution new environments are created in. Older environments keep theirs (`Ubuntu`). */
export const FYSO_DISTRIBUTION = "Fyso";
/** Its default user: what install.py and every environment run as. */
export const FYSO_USER = "fyso";

/**
 * Ubuntu 24.04.5 LTS for WSL, amd64, from Ubuntu's release server (a point release moves to
 * old-releases when the next one ships). Checksum from SHA256SUMS, whose signature by the
 * "Ubuntu CD Image Automatic Signing Key (2012)" verified when this pin was written.
 */
export const UBUNTU_WSL: Pinned & { readonly version: string } = {
  version: "24.04.5",
  urls: [
    "https://releases.ubuntu.com/noble/ubuntu-24.04.5-wsl-amd64.wsl",
    "https://old-releases.ubuntu.com/releases/noble/ubuntu-24.04.5-wsl-amd64.wsl",
  ],
  bytes: 388_975_696,
  sha256: "bb415d824822c4b878125729af451a5d18fb13d1cf5cbed9a7393ad64ac6039e",
};

/** The packages install.py and a confined environment need (preflight.ts checks the same). */
export const PACKAGES = ["python3", "git", "curl", "rsync", "lsof", "bubblewrap", "socat"] as const;

/**
 * Run as root inside a freshly imported distribution; safe to run again. It creates the
 * default user (no password: nothing in the framework asks for sudo), makes it the default
 * through /etc/wsl.conf (it replaces the image's, which also turns systemd on: environments
 * do not need it), and installs the packages.
 */
export const PROVISION = `set -eu
id -u ${FYSO_USER} >/dev/null 2>&1 || useradd --create-home --shell /bin/bash ${FYSO_USER}
printf '[user]\\ndefault=${FYSO_USER}\\n' > /etc/wsl.conf
export DEBIAN_FRONTEND=noninteractive
apt-get -o Acquire::Retries=3 update -qq
apt-get -o Acquire::Retries=3 install -y -qq --no-install-recommends ${PACKAGES.join(" ")} ca-certificates >/dev/null
echo provisioned`;

/**
 * Run elevated (one UAC prompt): installs WSL without a distribution, as `wsl --install
 * --no-distribution` does on Windows 11 and an up-to-date Windows 10 22H2. Where that fails,
 * Microsoft's manual steps: enable the two Windows features with dism. Exit 0 or 3010 (restart
 * needed) on success. No input from anywhere: the app passes it as -EncodedCommand.
 */
export const ELEVATED_INSTALL = `$ErrorActionPreference = 'Continue'
$system = Join-Path $env:SystemRoot 'System32'
& (Join-Path $system 'wsl.exe') --install --no-distribution
if ($LASTEXITCODE -eq 0) { exit 3010 }
$dism = Join-Path $system 'dism.exe'
& $dism /online /enable-feature /featurename:Microsoft-Windows-Subsystem-Linux /all /norestart
$a = $LASTEXITCODE
& $dism /online /enable-feature /featurename:VirtualMachinePlatform /all /norestart
$b = $LASTEXITCODE
if (($a -eq 0 -or $a -eq 3010) -and ($b -eq 0 -or $b -eq 3010)) { exit 3010 }
exit 1`;

/** What the person declining the UAC prompt looks like (Win32 ERROR_CANCELLED). */
export const UAC_DECLINED = 1223;

/**
 * powershell.exe's arguments that start ELEVATED_INSTALL elevated, wait for it, and exit with
 * its exit code, or with UAC_DECLINED when the person said no.
 */
export function elevatedInstallArgs(): string[] {
  const inner = Buffer.from(ELEVATED_INSTALL, "utf16le").toString("base64");
  const outer = `try {
  $p = Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand','${inner}') -Verb RunAs -WindowStyle Hidden -Wait -PassThru
  exit $p.ExitCode
} catch {
  if ($_.Exception.NativeErrorCode -eq ${UAC_DECLINED}) { exit ${UAC_DECLINED} }
  exit 1
}`;
  return ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", Buffer.from(outer, "utf16le").toString("base64")];
}

/** Prints `<HypervisorPresent> <VirtualizationFirmwareEnabled>` as True/False (not localized). */
export const VIRTUALIZATION_PROBE =
  "$c = Get-CimInstance Win32_ComputerSystem; $p = Get-CimInstance Win32_Processor | Select-Object -First 1; Write-Output \"$($c.HypervisorPresent) $($p.VirtualizationFirmwareEnabled)\"";

/**
 * Whether the processor's virtualization can run WSL2. A running hypervisor answers yes on its
 * own (Windows then reports the firmware setting as off, since the hypervisor owns it); null
 * when unknown.
 */
export function parseVirtualization(stdout: string): boolean | null {
  const m = /^(True|False)\s+(True|False)?/m.exec(stdout.trim());
  if (!m) return null;
  if (m[1] === "True") return true;
  return m[2] === undefined ? null : m[2] === "True";
}

/** Why a preparation stopped, each with its own advice in the window. */
export type SetupProblem =
  | "virtualization" // off in the firmware, or the Virtual Machine Platform missing after a restart
  | "declined" // the UAC prompt was refused
  | "policy" // WSL turned off by the organization (Software\Policies\WSL)
  | "network" // the download did not get through
  | "not-found" // the pinned image is no longer published
  | "checksum" // the download did not match
  | "disk" // not enough free space
  | "update" // WSL itself must be updated
  | "unsupported" // this Windows or processor cannot run it
  | "failed"; // anything else, with the log

/** The code WSL prints after its message, e.g. `Wsl/Service/CreateInstance/CreateVm/HCS/HCS_E_HYPERV_NOT_INSTALLED`. */
export function wslErrorCode(output: string): string | null {
  const m = /\bWsl\/[A-Za-z0-9_/]*?([A-Z][A-Z0-9_]*_[A-Z0-9_]+|0x[0-9a-fA-F]{1,8})\b/.exec(output);
  return m ? m[1]! : null;
}

const PROBLEMS: Readonly<Record<string, SetupProblem>> = {
  HCS_E_HYPERV_NOT_INSTALLED: "virtualization",
  HCS_E_SERVICE_NOT_AVAILABLE: "virtualization",
  WSL_E_VIRTUAL_MACHINE_PLATFORM_REQUIRED: "virtualization",
  WSL_E_WSL_OPTIONAL_COMPONENT_REQUIRED: "virtualization",
  WSL_E_VM_MODE_NOT_SUPPORTED: "virtualization",
  WSL_E_OS_NOT_SUPPORTED: "unsupported",
  WSL_E_LOCAL_SYSTEM_NOT_SUPPORTED: "unsupported",
  WSL_E_PLUGIN_REQUIRES_UPDATE: "update",
  WSL_E_FS_UPGRADE_NEEDED: "update",
  E_ACCESSDENIED: "policy",
  "0x800704ec": "policy", // ERROR_ACCESS_DISABLED_BY_POLICY
  "0x80070070": "disk", // ERROR_DISK_FULL
  "0x80070027": "disk", // ERROR_HANDLE_DISK_FULL
  "0x800701bc": "update", // the WSL 2 kernel needs an update
  WININET_E_CANNOT_CONNECT: "network",
  WININET_E_NAME_NOT_RESOLVED: "network",
};

export function problemOf(code: string | null): SetupProblem {
  return (code && (PROBLEMS[code] ?? PROBLEMS[code.toLowerCase()])) || "failed";
}

/** What the computer has, read without changing anything (src/setup/setup.ts gathers it). */
export type WindowsFacts = {
  /** HKLM\Software\Policies\WSL AllowWSL is 0. */
  readonly policyBlocked: boolean;
  /** `wsl.exe --version` exited 0: WSL (the Store package) is installed and answers. */
  readonly wslInstalled: boolean;
  /** The registered distributions; empty when none or when WSL does not answer. */
  readonly distributions: readonly string[];
  /** Fyso is registered and the preflight inside it found nothing missing; null when not asked. */
  readonly distributionReady: boolean | null;
};

/** What the app remembers between launches: that it installed WSL and in which boot. */
export type Resume = { readonly version: 1; readonly wslInstalledAt: number; readonly bootTime: number };

/** Two boot times this close are the same boot (uptime is read with a clock that drifts). */
const SAME_BOOT_MS = 2 * 60_000;

export function sameBoot(a: number, b: number): boolean {
  return Math.abs(a - b) < SAME_BOOT_MS;
}

/** What preparing this computer still has to do. */
export type WindowsNeed =
  | { readonly kind: "ready" }
  | { readonly kind: "blocked"; readonly problem: "policy" }
  /** WSL was installed in this boot: only a restart finishes it. */
  | { readonly kind: "restart" }
  /** `wsl`: install WSL (elevated, then a restart); `distribution`: download and import Fyso; `provision`: set Fyso up again. */
  | { readonly kind: "prepare"; readonly from: "wsl" | "distribution" | "provision"; readonly afterRestart: boolean };

/**
 * The next step, from what the computer says now (always the truth) and what the app remembers.
 * After a restart that followed the app's own WSL install it continues by itself (afterRestart).
 */
export function windowsNeed(facts: WindowsFacts, resume: Resume | null, bootTime: number): WindowsNeed {
  if (facts.policyBlocked) return { kind: "blocked", problem: "policy" };
  const restartPending = resume !== null && sameBoot(resume.bootTime, bootTime);
  const afterRestart = resume !== null && !restartPending;
  const registered = facts.distributions.some((d) => d.toLowerCase() === FYSO_DISTRIBUTION.toLowerCase());
  if (registered && facts.distributionReady) return { kind: "ready" };
  if (restartPending) return { kind: "restart" };
  if (!facts.wslInstalled) return { kind: "prepare", from: "wsl", afterRestart };
  return { kind: "prepare", from: registered ? "provision" : "distribution", afterRestart };
}

/** Free space the preparation needs on the drive that holds the distribution (the download, the unpacked image and its packages, a first environment). */
export const DISK_NEEDED_BYTES = 6 * 1024 ** 3;
