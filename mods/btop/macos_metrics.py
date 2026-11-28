"""Sample local macOS counters in the units expected by the Herdr btop bar."""

import ctypes
import json
import re
import subprocess
import time


def command(*args):
    return subprocess.check_output(args, text=True, stderr=subprocess.DEVNULL, timeout=3)


def cpu_counters():
    mach = ctypes.CDLL("/usr/lib/libSystem.B.dylib")
    ticks = (ctypes.c_uint * 4)()
    count = ctypes.c_uint(4)
    if mach.host_statistics(mach.mach_host_self(), 3, ctypes.byref(ticks), ctypes.byref(count)):
        raise RuntimeError("CPU counters unavailable")
    return int(ticks[2]), sum(ticks)


def memory():
    total = int(command("/usr/sbin/sysctl", "-n", "hw.memsize"))
    vm = command("/usr/bin/vm_stat")
    page = int(re.search(r"page size of (\d+) bytes", vm)[1])
    values = {key: int(value) * page for key, value in re.findall(r"^([^:\n]+):\s+(\d+)\.", vm, re.M)}
    used = sum(values.get(key, 0) for key in ("Pages active", "Pages wired down", "Pages occupied by compressor"))
    try:
        swap = command("/usr/sbin/sysctl", "-n", "vm.swapusage")
    except (OSError, subprocess.SubprocessError):
        swap = ""
    swap_values = {
        key: round(float(value) * 1024 ** ("KMGT".index(unit) + 1))
        for key, value, unit in re.findall(r"(total|free) = ([\d.]+)([KMGT])", swap)
    }
    return {
        "MemTotal": total,
        "MemAvailable": max(0, total - used),
        "SwapTotal": swap_values.get("total", 0),
        "SwapFree": swap_values.get("free", 0),
    }


def network():
    try:
        lines = command("/usr/sbin/netstat", "-ibn").splitlines()
        if not lines:
            return None, None
        headings = lines[0].split()
        incoming = headings.index("Ibytes")
        outgoing = headings.index("Obytes")
        seen = set()
        received = sent = 0
        for line in lines[1:]:
            columns = line.split()
            if len(columns) <= outgoing or not columns[2].startswith("<Link#"):
                continue
            name = columns[0]
            if name in seen or not re.fullmatch(r"en\d+", name):
                continue
            seen.add(name)
            received += int(columns[incoming])
            sent += int(columns[outgoing])
        return (received, sent) if seen else (None, None)
    except (ValueError, OSError, subprocess.SubprocessError):
        return None, None


if __name__ == "__main__":
    idle, total = cpu_counters()
    rx, tx = network()
    print(json.dumps({"idle": idle, "total": total, "mem": memory(), "rx": rx, "tx": tx, "at": time.time() * 1000}))
