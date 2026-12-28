# Queue helper

Shows another computer's heavy-run queue in the panel. The other computer sends its queue to the home computer over SSH, on every change and every 5 seconds. The panel reads what arrived.

| | Home computer | Other computer |
| --- | --- | --- |
| Runs on | Linux with systemd | macOS, Linux with systemd, or Windows |
| Needs | OpenSSH's server, Git, Node 24 or later | OpenSSH's client, Git, Node 24 or later |
| Installs | A receiver on port 28722 | A sender that starts by itself |

Both computers have to be on the same network. Run everything as yourself. Only opening the firewall, or installing OpenSSH where it is missing, needs an administrator.

## Set up

Choose the other computer in the panel's picker. It shows each command in turn, ready to copy.

1. On the home computer, install the receiver:

   ```sh
   d=$(mktemp -d) && git clone -q --depth 1 https://github.com/albertc71/heavy-run-queue-panel "$d" && bash "$d/helper/install-receiver.sh"
   ```

   It prints the firewall command when one is needed, then the exact command for step 2.

2. On the other computer, run that command. It ends with one line for the home computer. On Windows, use PowerShell.
3. On the home computer, run that line. The queue arrives within seconds.

On a Mac, macOS may ask whether node may find devices on your local network. Choose **Allow**.

On Windows, everything goes into `%LOCALAPPDATA%\herq-queue-helper`, and the sender starts when you sign in. If the OpenSSH client is missing, setup stops and gives the command that adds it. That one needs an administrator:

```powershell
Add-WindowsCapability -Online -Name OpenSSH.Client~~~~0.0.1.0
```

On Linux, the sender and the receiver normally stop when you sign out and start again when you sign in.

Run step 1 again to update the receiver. To update the sender, run step 2 again. Update the receiver first: an older one leaves out what a newer sender adds.

After an OpenSSH update on the home computer, run `systemctl --user restart herq-queue-receiver.service` there. The update restarts only the system's own SSH service, and until then the receiver may refuse new connections.

## Placeholder runs

A heavy run that only keeps a place for work done outside it reads near 0. A sender on Linux can measure the work instead, as [the panel does at home](../README.md#placeholder-runs). It is off until you turn it on:

```sh
~/.local/share/herq-queue-helper/app/helper/install-sender.mjs --placeholder-runs on
```

It costs the same as at home. The sender then reads the command line of each running run's first program, when that program is `sh`, keeps only the program number from it, and depends on the name of Infinitary's `heavy-run-hold.sh`. To turn it off, run the same command with `off`. Updating the sender keeps your choice.

## Check

On the home computer:

```sh
~/.local/libexec/herq-queue-helper/helper/install-receiver.sh check
```

On a Mac that sends:

```sh
~/Library/Application\ Support/herq-queue-helper/app/helper/install-sender.mjs check
```

On a Linux computer that sends:

```sh
~/.local/share/herq-queue-helper/app/helper/install-sender.mjs check
```

On Windows, in PowerShell:

```powershell
node "$env:LOCALAPPDATA\herq-queue-helper\app\helper\install-sender.mjs" check
```

Each line starts with `OK`, or with `Fix` and the command to run.

## Remove

Run the same script with `uninstall` in place of `check`, on each computer. On the home computer it also prints the commands that close the firewall port again: one for each ufw rule that lets it in. Rules that also open other ports come last, on their own.

On Debian and Ubuntu, only an administrator may read ufw's rules. The home computer then prints one command for each network it is on now. If it was on another network before, run `sudo ufw show added` and delete each rule for the port with `sudo ufw delete` and the words after `ufw`.

To stop one computer and keep the others, run this on the home computer:

```sh
~/.local/libexec/herq-queue-helper/helper/install-receiver.sh remove <computer>
```

## A queue from Windows

Reading Infinitary's saved queue on Windows can stop Infinitary from saving it, so the sender there reads only Infinitary's log and rebuilds the queue from it.

The log does not say what a run uses. Infinitary puts each run in a Windows job named after the number and start time of the run's first program. The sender notes when each job appears, matches it to its run by time, and reads its CPU and memory. A new run's use shows after about 10 seconds. A run shows no use while more than one job could be its own. That happens when two runs start within about a tenth of a second of each other, or when Infinitary opens another shell for a crewmate in the five seconds before a run. For a run that started before the sender did, it can also happen with one that started in the two minutes before it, or with an older shell that has only recently started its programs. It ends when they can be told apart, at the latest when one of the two closes. While any run has no use to show, the panel also leaves out that computer's other apps and free room.

The log does not say everything. When the rebuilt queue and the numbers in the log differ, the panel says that it may be missing runs or still show ended ones. That can happen after setup, after Infinitary restarts, and now and then for a few minutes. It clears by itself as runs start and end.

The numbers cannot show every difference. A run that was already waiting before the log's first line can be missing until a later line names it. If a line never reaches the log, an ended run can stay listed until a later line shows the difference.

## What it opens

- The receiver is an SSH service of its own, run by your account. The computer's own SSH service is not used or changed.
- It accepts only the keys you add. Each key can only send its own computer's queue: no commands, terminal, files or forwarding, and no password.
- The suggested ufw command lets in each network that the home computer's own network cards are on, and the VPN's when its traffic goes through one. To keep one out, such as a network for guests, leave out its `sudo ufw allow` part.
- A wrong or missing key is refused and never locks a computer out.
- The sender trusts only the home computer's own host key, and its private key never leaves it.
- A message holds task keys, times, wait reasons, and the CPU and memory runs asked for or reached. It also says what each running run uses now: its CPU and memory, when they were read and over how long. To read that on a Mac or Linux, the sender looks at every program's number, parent, group, start time, state and counters, as the panel does at home. On Windows it keeps one PowerShell open while Infinitary runs, which looks for new jobs of Infinitary's ten times a second and reads their counters, and every program's number, start time and memory. None of those are sent, and no command line is read unless you turn on [placeholder runs](#placeholder-runs). Received queues stay in memory-backed storage until you sign out.
- Another port: run `install-receiver.sh --port <number>`, then step 2 again.
