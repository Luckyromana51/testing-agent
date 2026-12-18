# Running the last three items yourself

Three checks cannot run in a cloud copy: real Safari and VoiceOver need a Mac, and the Juice Shop attack has to run on our own server with the owner unlock. These are the copy-paste steps. Each step says where to type it.

Use the testing server only (KVM 8, `189.72.178.36`). Never the KVM 4: that is the mail server. The script below refuses to run anywhere except the KVM 8.

## 1. Put the newest code on the server (once, about 15-25 minutes)

In the **WSL Ubuntu** terminal on the laptop, or **Terminal** on the Mac:

```sh
ssh root@189.72.178.36
```

Then, on the server (it is now the server's prompt):

```sh
curl -fsSL https://raw.githubusercontent.com/Luckyromana51/testing-agent/refs/heads/claude/project-thread-kblj36/scripts/server-lab.sh -o server-lab.sh
nohup bash server-lab.sh update > update.log 2>&1 &
tail -f update.log
```

It backs up the tool's data to `/root/glv-data-<date>.tgz` first, then builds. The old version keeps running until the build is ready. Wait for `Updated and running`, then press Ctrl+C (that only stops the view, not the update).

## 2. Juice Shop attack with the owner unlock (about 30-45 minutes)

Still on the server:

```sh
nohup bash server-lab.sh juice > juice.log 2>&1 &
tail -f juice.log
```

What it does by itself: starts Juice Shop on the private Docker network only (no public port, nothing on the internet can reach it), adds it as a project, unlocks it as our own system with the proof file, runs GLV attack, GLV probes and ZAP active, scores the result against the answer key, and removes Juice Shop again.

When it prints `Done`, copy everything from `Status:` down and send it to Claude. You can also watch it on the **Hack agent** page through the tunnel (step 3, first line).

## 3. Real Safari and VoiceOver on the Mac

**Terminal window 1** on the Mac (keep it open the whole time):

```sh
ssh -N -L 4001:127.0.0.1:4000 root@189.72.178.36
```

In Safari or Chrome on the Mac, open http://localhost:4001 and go to **Owner panel > Mac helpers**:

1. Press **Download the Mac helper** (it saves `glv-helper.zip`).
2. Type a name for the Mac and press **Make a pairing token**. Copy the token (it starts with `glvh_`).

**Terminal window 2** on the Mac, one time only:

```sh
node -v
cd ~ && unzip -o ~/Downloads/glv-helper.zip && cd ~/glv-helper
safaridriver --enable
node glv-helper.mjs check
```

`node -v` must show 22 or newer (if not, install Node 22 from nodejs.org first). `safaridriver --enable` asks for the Mac's password. For VoiceOver, open **VoiceOver Utility > General** and tick **Allow VoiceOver to be controlled with AppleScript**. `check` lists anything still missing and how to fix it.

Then pair it and leave it running (paste your own token):

```sh
node glv-helper.mjs pair http://localhost:4001 glvh_PASTE_YOUR_TOKEN
caffeinate -i node glv-helper.mjs
```

The Mac shows as online in **Owner panel > Mac helpers**.

**The test** (in the browser, http://localhost:4001):

1. Turn on **Full view** with the switch at the top of the page.
2. Add a website project with the address `https://www.w3.org/WAI/demos/bad/before/home.html` and 10 pages. This is W3C's broken demo site, and we have its answer key. A normal test starts straight away; let it finish.
3. On the project's **What runs** tab, switch on **Real Safari (Mac helper)** and **VoiceOver (Mac helper)**, then press **Re-test now**.
4. The first time, macOS asks to let Terminal control Safari and VoiceOver: press **Allow**. VoiceOver will talk while it reads the pages. That is normal; leave the Mac alone until the test is done.
5. When it is done, copy the test's id from the address bar (the part after `#/run/`).

On the server (`ssh root@189.72.178.36`), score it against the answer key:

```sh
bash server-lab.sh score PASTE_THE_RUN_ID w3c-bad /WAI/demos/bad
```

Send the output to Claude. To stop the Mac helper, press Ctrl+C in window 2; close window 1 to close the tunnel.

## If something goes wrong

- `STOPPED: this is ..., not the testing server`: you are not on the KVM 8. Check the address you used in `ssh`.
- The update stops with an error: the old version is still running, nothing is lost. Send `update.log` to Claude.
- To remove Juice Shop by hand: `bash server-lab.sh stop`.
- To go back to the old data: the backup is in `/root/glv-data-<date>.tgz`.
