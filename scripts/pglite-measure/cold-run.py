"""Cold runs for DOR-5402 (brief section 8). Run by a person right after logging in, through
cold-run.sh. Python, not Node, on purpose: the first shape after a restart must also pay to load
Node itself, so nothing here may start Node before that shape does.

For each shape, in the order given: restore its seeded homes (APFS clones, which read no data),
start the bundle, time start to "ready" (GET /api/health, and the space app's /health for
pglite-space), then start to the first text_delta of the reply to "hello" in a fresh chat (test
runtime), then stop it by its PID. One JSON results file holds the time since boot, the load and
every number.
"""

import json
import os
import shutil
import signal
import subprocess
import sys
import time
import urllib.parse
import urllib.request
import uuid

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
BUNDLE = os.path.join(HERE, "out", "x", "start.mjs")
CLEAN = os.path.join(os.path.expanduser("~"), ".pglite-measure", "clean")
WORK = os.path.join(os.path.expanduser("~"), ".pglite-measure", "cold")
PORT = 7750
SPACE_PORT = 7751
POLL_S = 0.05


def now_ms():
    return time.monotonic() * 1000.0


def sysctl(name):
    return subprocess.run(["sysctl", "-n", name], capture_output=True, text=True).stdout.strip()


def seconds_since_boot():
    # kern.boottime looks like "{ sec = 1700000000, usec = 0 } ..."
    raw = sysctl("kern.boottime")
    sec = int(raw.split("sec =")[1].split(",")[0])
    return round(time.time() - sec, 1)


def node_binary():
    found = shutil.which("node")
    if not found:
        raise SystemExit("node is not on PATH")
    return found


def restore(shape):
    root = os.path.join(WORK, "run")
    shutil.rmtree(root, ignore_errors=True)
    os.makedirs(WORK, exist_ok=True)
    subprocess.run(["cp", "-cR", os.path.join(CLEAN, "today"), root], check=True)
    if shape != "today":
        subprocess.run(["cp", "-cR", os.path.join(CLEAN, "pglite", "pg"), os.path.join(root, "pg")], check=True)
    home = os.path.join(root, "home")
    for d in [home, os.path.join(home, ".claude"), os.path.join(root, "dork"), os.path.join(root, "space")]:
        os.makedirs(d, exist_ok=True)
    return root


def env_for(shape, root):
    home = os.path.join(root, "home")
    # The same set shapes.ts gives the warm runs; a throwaway home on this server process only.
    return {
        "PATH": os.environ.get("PATH", ""),
        "NODE_ENV": "production",
        "HOME": home,
        "CLAUDE_CONFIG_DIR": os.path.join(home, ".claude"),
        "CODEX_HOME": os.path.join(home, ".codex"),
        "XDG_CONFIG_HOME": os.path.join(home, ".config"),
        "XDG_DATA_HOME": os.path.join(home, ".local", "share"),
        "DORK_HOME": os.path.join(root, "dork"),
        "DORKOS_TEST_RUNTIME": "true",
        "DORKOS_PORT": str(PORT),
        "DORKOS_HOST": "127.0.0.1",
        "DORKOS_BOUNDARY": root,
        "DORKOS_DEFAULT_CWD": home,
        "DORKOS_NO_ROOM_INTRODUCTIONS": "true",
        "DO_NOT_TRACK": "1",
        "DORKOS_TELEMETRY_DISABLED": "1",
        "PGLITE_SHAPE": shape,
        "PGLITE_STORE": os.path.join(root, "pg"),
        "PGLITE_SPACE_PORT": str(SPACE_PORT),
        "PGLITE_SPACE_SCRATCH": os.path.join(root, "space"),
        "PGLITE_MIGRATIONS_DIR": os.path.join(ROOT, "apps", "space", "migrations") + "/",
    }


def answers(url):
    try:
        with urllib.request.urlopen(url, timeout=1) as response:
            return response.status == 200
    except Exception:
        return False


def first_reply(cwd):
    """POST "hello" to a fresh chat, read the session id from the 202, replay its events from the
    start and return when the first text_delta frame arrives (scripts/q3-contention/turns.ts)."""
    asked = str(uuid.uuid4())
    body = json.dumps({"content": "hello", "cwd": cwd, "create": True}).encode()
    request = urllib.request.Request(
        f"http://127.0.0.1:{PORT}/api/sessions/{asked}/messages",
        data=body,
        headers={"content-type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=60) as response:
        if response.status != 202:
            raise RuntimeError(f"messages answered {response.status}")
        accepted = json.loads(response.read() or b"{}")
    session = accepted.get("sessionId") or accepted.get("id") or asked
    url = f"http://127.0.0.1:{PORT}/api/sessions/{session}/events?after=0&cwd={urllib.parse.quote(cwd)}"
    events = urllib.request.Request(url, headers={"accept": "text/event-stream"})
    with urllib.request.urlopen(events, timeout=60) as stream:
        event = None
        for raw in stream:
            line = raw.decode("utf-8", "replace").rstrip("\n")
            if line.startswith("event:"):
                event = line.split(":", 1)[1].strip()
            elif line == "":
                event = None
            elif line.startswith("data:") and event == "text_delta":
                return session
    raise RuntimeError("the events stream ended before any text_delta")


def run(shape, log):
    root = restore(shape)
    started = now_ms()
    with open(log, "ab") as out:
        child = subprocess.Popen([node_binary(), BUNDLE], env=env_for(shape, root), stdout=out, stderr=out)
    result = {"shape": shape, "pid": child.pid}
    try:
        deadline = started + 180_000
        api_up = False
        space_up = shape != "pglite-space"
        while not (api_up and space_up):
            if child.poll() is not None:
                raise RuntimeError(f"{shape} exited during boot ({child.returncode}); see {log}")
            if now_ms() > deadline:
                raise RuntimeError(f"{shape} was not ready in 180 s")
            if not api_up:
                api_up = answers(f"http://127.0.0.1:{PORT}/api/health")
            if not space_up:
                space_up = answers(f"http://127.0.0.1:{SPACE_PORT}/health")
            if not (api_up and space_up):
                time.sleep(POLL_S)
        result["readyMs"] = round(now_ms() - started, 1)
        first_reply(os.path.join(root, "home"))
        result["firstReplyMs"] = round(now_ms() - started, 1)
    finally:
        # Our own process, by its PID only.
        if child.poll() is None:
            os.kill(child.pid, signal.SIGTERM)
            try:
                child.wait(timeout=5)
            except subprocess.TimeoutExpired:
                os.kill(child.pid, signal.SIGKILL)
                child.wait()
    return result


def main():
    # Its own time limit: three legs fit well inside 15 minutes; past that something is wrong.
    signal.alarm(900)
    first = sys.argv[1] if len(sys.argv) > 1 else ""
    orders = {
        "today": ["today", "pglite-space", "pglite-only"],
        "pglite-space": ["pglite-space", "pglite-only", "today"],
    }
    if first not in orders:
        raise SystemExit("usage: cold-run.sh today|pglite-space")
    out_dir = sys.argv[2] if len(sys.argv) > 2 else WORK
    os.makedirs(out_dir, exist_ok=True)
    stamp = time.strftime("%Y-%m-%dT%H-%M-%S")
    results = {
        "first": first,
        "secondsSinceBootAtStart": seconds_since_boot(),
        "loadAtStart": sysctl("vm.loadavg"),
        "machine": {
            "cpu": sysctl("machdep.cpu.brand_string"),
            "memBytes": sysctl("hw.memsize"),
            "model": sysctl("hw.model"),
            "macos": subprocess.run(["sw_vers", "-productVersion"], capture_output=True, text=True).stdout.strip(),
        },
        "legs": [],
    }
    log = os.path.join(out_dir, f"cold-{first}-{stamp}-server.log")
    for index, shape in enumerate(orders[first]):
        leg = {"leg": index + 1, "cold": index == 0, "loadBefore": sysctl("vm.loadavg")}
        try:
            leg.update(run(shape, log))
        except Exception as error:  # record and go on; the person should not have to restart
            leg.update({"shape": shape, "error": str(error)})
        results["legs"].append(leg)
        print(json.dumps(leg), flush=True)
    path = os.path.join(out_dir, f"cold-{first}-{stamp}.json")
    with open(path, "w") as handle:
        json.dump(results, handle, indent=2)
    print(f"Results: {path}")


if __name__ == "__main__":
    main()
