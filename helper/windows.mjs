// What only Windows needs: where its programs are, a key only its owner can read, and a service without an
// administrator, which there is a Task Scheduler entry.
import { platform } from "node:os";
import { join } from "node:path";
import { must, run } from "./setup.mjs";

export const system = (...path) => join(process.env.SystemRoot || "C:\\Windows", "System32", ...path);

/** Windows' own OpenSSH by its full path: another one on the PATH, such as Git's, keeps keys and settings differently. */
export const sshTool = (name) => platform() === "win32" ? system("OpenSSH", `${name}.exe`) : name;

export const NO_SSH = "This computer has no OpenSSH client. To add it, run this in PowerShell as an administrator: Add-WindowsCapability -Online -Name OpenSSH.Client~~~~0.0.1.0";

const TASK = "HERQ queue sender";
/** A minute, since the first PowerShell after a start can take many seconds. */
const POWERSHELL_WITHIN_MS = 60_000;

/** Values reach a script as environment variables, so nothing in a path is ever read as PowerShell. */
const powerShell = (script, values, words) => must(
  system("WindowsPowerShell", "v1.0", "powershell.exe"),
  ["-NoProfile", "-NonInteractive", "-Command", `$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'\n${script}`],
  words,
  { env: { ...process.env, HERQ_TASK: TASK, ...values }, timeout: POWERSHELL_WITHIN_MS },
);

/** Leaves the key file readable for this account alone. ssh-keygen also lets administrators and the system in. */
export async function lockKey(path) {
  const words = "The key could not be kept to this account.";
  const [, sid] = /"(S-1-[0-9-]+)"/.exec(await must(system("whoami.exe"), ["/user", "/fo", "csv", "/nh"], words)) ?? [];
  await must(system("icacls.exe"), [path, "/reset"], words);
  await must(system("icacls.exe"), [path, "/inheritance:r", "/grant:r", `*${sid}:F`], words);
}

/**
 * The sender's own processes. Removing or stopping the entry ends conhost alone and leaves node and ssh running, so
 * they are found by what only they were started with.
 */
const OWN = `$own = { Get-CimInstance Win32_Process -Filter "Name='conhost.exe' OR Name='node.exe' OR Name='ssh.exe'" |
  Where-Object { $_.CommandLine -and ($_.CommandLine.Contains($env:HERQ_SENDER) -or $_.CommandLine.Contains($env:HERQ_ALIAS)) } }
`;

/**
 * `sender` is the path of the installed queue-sender.mjs, and `alias` the name its ssh gives the home.
 * A second trigger tries every minute and starts nothing while the sender runs, so one that ended comes back without a
 * new sign-in. The one at sign-in can fail: conhost needs Windows' console driver, which is loaded only once some other
 * console program has started.
 */
export const windowsTask = (sender, alias) => {
  const values = { HERQ_SENDER: sender, HERQ_ALIAS: `HostKeyAlias=${alias}` };
  return {
    async start(words) {
      await powerShell(`$me = "$env:USERDOMAIN\\$env:USERNAME"
$action = New-ScheduledTaskAction -Execute $env:HERQ_CONHOST -Argument $env:HERQ_ARGUMENTS
$triggers = (New-ScheduledTaskTrigger -AtLogOn -User $me), (New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 1))
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit 0 -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $env:HERQ_TASK -Action $action -Trigger $triggers -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName $env:HERQ_TASK`, {
        ...values, HERQ_CONHOST: system("conhost.exe"), HERQ_ARGUMENTS: ["--headless", ...words.map((word) => `"${word}"`)].join(" "),
      }, "The service could not be started.");
    },
    async stop() {
      await powerShell(`${OWN}Get-ScheduledTask -TaskName $env:HERQ_TASK -ErrorAction SilentlyContinue | Unregister-ScheduledTask -Confirm:$false
for ($try = 0; $try -lt 50; $try++) {
  $left = & $own
  if (-not $left) { exit 0 }
  $left | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Milliseconds 100
}
throw 'It still runs.'`, values, "The service could not be stopped.");
    },
    runs: async () => (await powerShell(`${OWN}if (& $own | Where-Object Name -eq 'node.exe') { 'runs' }`, values, "This account's programs could not be listed.")) === "runs",
  };
};
