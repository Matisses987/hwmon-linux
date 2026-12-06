#!/usr/bin/env python3
"""hwmon — 跨桌面环境的硬件状态行（功耗 / CPU 频率 / 占用 / 温度 / 风扇）

不依赖 GNOME、KDE 或任何特定面板，只读 /sys 与 /proc，任何 Linux 都能跑。
适合喂给 waybar / polybar / i3blocks / tmux / 自己写的小脚本。

用法:
    hwmon.py                       # 人类可读一行
    hwmon.py -f waybar             # waybar JSON
    hwmon.py -f polybar            # polybar 文本（可带 %{F#...} 颜色）
    hwmon.py -f i3blocks           # i3blocks 格式（文本 + 短文本）
    hwmon.py -f json               # 完整字段 JSON
    hwmon.py -w 2                  # 常驻，每 2 秒刷新（waybar 用不到，i3blocks 可用）
    hwmon.py --interval 0.2        # RAPL 差分窗口（秒）

可选开关（默认全开）:
    --no-power --no-freq --no-load --no-temp --no-gpu --no-fan
"""

import argparse
import json
import os
import sys
import time

HWMON = '/sys/class/hwmon'
POWERCAP = '/sys/class/powercap'
CPUFREQ = '/sys/devices/system/cpu'
POWER_SUPPLY = '/sys/class/power_supply'


# ---------- 底层读取 ----------

def read_text(path):
    try:
        with open(path, 'r', errors='replace') as f:
            return f.read().strip()
    except (OSError, IOError):
        return None


def read_num(path):
    t = read_text(path)
    if t is None or t == '':
        return None
    try:
        return float(t)
    except ValueError:
        return None


def hwmon_map():
    """name -> 目录，比如 {'k10temp': '/sys/class/hwmon/hwmon4'}"""
    out = {}
    try:
        entries = os.listdir(HWMON)
    except OSError:
        return out
    for e in entries:
        if not e.startswith('hwmon'):
            continue
        d = os.path.join(HWMON, e)
        name = read_text(os.path.join(d, 'name'))
        if name:
            out.setdefault(name, d)
    return out


# ---------- RAPL（CPU 封装功耗） ----------

def rapl_domains():
    """返回 [(dir, max_energy_uj)]；有子域时只用子域，避免父域重复计数。"""
    if not os.path.isdir(POWERCAP):
        return []
    tops = sorted(d for d in os.listdir(POWERCAP) if d.startswith('intel-rapl:'))
    subs = []
    for t in tops:
        base = os.path.join(POWERCAP, t)
        for s in sorted(os.listdir(base)):
            if s.startswith(t + ':'):
                subs.append(os.path.join(base, s))
    dirs = subs or [os.path.join(POWERCAP, t) for t in tops]
    out = []
    for d in dirs:
        mx = read_num(os.path.join(d, 'max_energy_range_uj'))
        if mx:
            out.append((d, mx))
    return out


def rapl_energy(domains):
    vals = []
    for d, mx in domains:
        v = read_num(os.path.join(d, 'energy_uj'))
        if v is None:
            return None
        vals.append((d, v, mx))
    return vals


def rapl_watts(domains, window=0.2):
    a = rapl_energy(domains)
    if not a:
        return None
    time.sleep(window)
    b = rapl_energy(domains)
    if not b:
        return None
    total = 0.0
    for (d, va, mx), (_, vb, _) in zip(a, b):
        delta = vb - va
        if delta < 0:          # 计数器回绕
            delta += mx
        total += delta
    return total / 1e6 / window


# ---------- 电池 ----------

def battery():
    for i in range(4):
        base = os.path.join(POWER_SUPPLY, f'BAT{i}')
        if not os.path.isdir(base):
            continue
        watts = read_num(os.path.join(base, 'power_now'))
        if watts is not None:
            watts /= 1e6
        else:
            cur = read_num(os.path.join(base, 'current_now'))
            volt = read_num(os.path.join(base, 'voltage_now'))
            if cur is not None and volt is not None:
                watts = abs(cur * volt) / 1e12
        return {
            'watts': watts,
            'capacity': read_num(os.path.join(base, 'capacity')),
            'status': read_text(os.path.join(base, 'status')),
            'voltage': (read_num(os.path.join(base, 'voltage_now')) or 0) / 1e6 or None,
        }
    return None


def ac_online():
    for i in range(4):
        for name in (f'AC{i}', f'ACAD{i}', f'ADP{i}'):
            v = read_num(os.path.join(POWER_SUPPLY, name, 'online'))
            if v is not None:
                return v == 1
    return None


# ---------- CPU ----------

def cpu_times():
    t = read_text('/proc/stat')
    if not t:
        return None
    for line in t.splitlines():
        if line.startswith('cpu '):
            f = [float(x) for x in line.split()[1:]]
            idle = f[3] + (f[4] if len(f) > 4 else 0)
            return {'total': sum(f), 'idle': idle}
    return None


def cpu_freqs():
    out = []
    for i in range(os.cpu_count() or 1):
        v = read_num(os.path.join(CPUFREQ, f'cpu{i}', 'cpufreq', 'scaling_cur_freq'))
        if v is None:
            v = read_num(os.path.join(CPUFREQ, f'cpu{i}', 'cpufreq', 'cpuinfo_cur_freq'))
        out.append(v / 1000 if v else None)
    return out


def freq_limits():
    base = os.path.join(CPUFREQ, 'cpu0', 'cpufreq')
    lo = read_num(os.path.join(base, 'cpuinfo_min_freq'))
    hi = read_num(os.path.join(base, 'cpuinfo_max_freq'))
    return (lo / 1000 if lo else None,
            hi / 1000 if hi else None,
            read_text(os.path.join(base, 'scaling_governor')),
            read_text(os.path.join(base, 'scaling_driver')))


def meminfo():
    t = read_text('/proc/meminfo')
    if not t:
        return None
    d = {}
    for line in t.splitlines():
        k, _, v = line.partition(':')
        d[k] = float(v.split()[0]) if v.split() else 0
    total = d.get('MemTotal', 0) / 1024 ** 2
    avail = d.get('MemAvailable', 0) / 1024 ** 2
    return {'total': total, 'used': total - avail, 'pct': (1 - avail / total) * 100 if total else None}


# ---------- GPU / 温度 / 风扇 ----------

def gpu_busy():
    for c in range(4):
        v = read_num(f'/sys/class/drm/card{c}/device/gpu_busy_percent')
        if v is not None:
            return v
    return None


def gpu_power():
    hw = hwmon_map()
    for name in ('amdgpu', 'nouveau', 'i915'):
        d = hw.get(name)
        if d:
            v = read_num(os.path.join(d, 'power1_input'))
            if v is not None:
                return v / 1e6
    return None


def gpu_freq():
    hw = hwmon_map()
    d = hw.get('amdgpu')
    if d:
        v = read_num(os.path.join(d, 'freq1_input'))
        if v:
            return v / 1e6
    return None


def temp_of(hw, names, index=1):
    for n in names:
        d = hw.get(n)
        if not d:
            continue
        v = read_num(os.path.join(d, f'temp{index}_input'))
        if v is not None:
            return v / 1000
    return None


def fan_rpm(hw):
    d = hw.get('thinkpad') or hw.get('dell_smm') or hw.get('asus')
    if not d:
        return None
    for i in (1, 2):
        v = read_num(os.path.join(d, f'fan{i}_input'))
        if v is not None:
            return v
    return None


# ---------- 汇总 ----------

class Monitor:
    def __init__(self, window=0.2):
        self.window = window
        self.prev_cpu = None
        self.prev_ts = None
        self.peak_mhz = None

    def sample(self):
        hw = hwmon_map()
        bat = battery()
        rapl = rapl_watts(rapl_domains(), self.window)
        gpw = gpu_power()

        # 整机功耗：放电时电池最准（含屏/内存/风扇）
        total = None
        source = None
        if bat and bat['watts'] and bat['watts'] > 0.05 and bat['status'] == 'Discharging':
            total, source = bat['watts'], '电池'
        elif rapl is not None:
            total, source = rapl + (gpw or 0), 'CPU+GPU'
        elif bat and bat['watts']:
            total, source = bat['watts'], '电池'

        now = time.monotonic()
        cpu = cpu_times()
        load = None
        if cpu and self.prev_cpu:
            dt = cpu['total'] - self.prev_cpu['total']
            di = cpu['idle'] - self.prev_cpu['idle']
            if dt > 0:
                load = max(0.0, min(100.0, (1 - di / dt) * 100))
        self.prev_cpu = cpu

        freqs = [v for v in cpu_freqs() if v]
        avg = sum(freqs) / len(freqs) if freqs else None
        lo, hi, gov, drv = freq_limits()

        return {
            'total_w': total, 'total_source': source,
            'rapl_w': rapl, 'gpu_w': gpw,
            'bat_w': bat['watts'] if bat else None,
            'bat_pct': bat['capacity'] if bat else None,
            'bat_status': bat['status'] if bat else None,
            'ac_online': ac_online(),
            'cpu_avg_mhz': avg,
            'cpu_min_mhz': lo, 'cpu_max_mhz': hi,
            'cpu_load': load,
            'governor': gov, 'driver': drv,
            'cpu_temp': temp_of(hw, ('k10temp', 'coretemp', 'zenpower')),
            'gpu_temp': temp_of(hw, ('amdgpu', 'nouveau', 'i915')),
            'nvme_temp': temp_of(hw, ('nvme',)),
            'gpu_busy': gpu_busy(), 'gpu_mhz': gpu_freq(),
            'mem': meminfo(),
            'fan_rpm': fan_rpm(hw),
        }


def fmt_w(v):
    return '—' if v is None else f'{v:.1f} W'


def render(d, fmt, opts):
    parts_txt = []
    if opts.power and d['total_w'] is not None:
        parts_txt.append(fmt_w(d['total_w']))
    if opts.freq and d['cpu_avg_mhz']:
        parts_txt.append(f"{d['cpu_avg_mhz'] / 1000:.2f} GHz")
    if opts.load and d['cpu_load'] is not None:
        parts_txt.append(f"{d['cpu_load']:.0f}%")
    if opts.temp and d['cpu_temp'] is not None:
        parts_txt.append(f"{d['cpu_temp']:.0f}°C")
    if opts.gpu and d['gpu_busy'] is not None:
        parts_txt.append(f"GPU {d['gpu_busy']:.0f}%")
    text = ' · '.join(parts_txt) or 'n/a'

    if fmt == 'waybar':
        return json.dumps({
            'text': text,
            'tooltip': tooltip(d),
            'class': 'hwmon',
        }, ensure_ascii=False)
    if fmt == 'i3blocks':
        return f"{text}\n{text}\n#4a90d9"
    if fmt == 'json':
        return json.dumps(d, ensure_ascii=False)
    return text


def tooltip(d):
    rows = []
    if d['total_w'] is not None:
        rows.append(f"整机功耗  {d['total_w']:.1f} W ({d['total_source']})")
    if d['rapl_w'] is not None:
        rows.append(f"CPU 封装  {d['rapl_w']:.1f} W")
    if d['gpu_w'] is not None:
        rows.append(f"GPU 功耗  {d['gpu_w']:.1f} W")
    if d['cpu_avg_mhz']:
        rows.append(f"CPU 频率  {d['cpu_avg_mhz']:.0f} MHz")
    if d['cpu_load'] is not None:
        rows.append(f"CPU 占用  {d['cpu_load']:.1f} %")
    if d['cpu_temp'] is not None:
        rows.append(f"CPU 温度  {d['cpu_temp']:.0f} °C")
    if d['gpu_busy'] is not None:
        rows.append(f"GPU       {d['gpu_busy']:.0f}% · {d['gpu_temp']:.0f} °C")
    if d['mem']:
        rows.append(f"内存      {d['mem']['used']:.1f}/{d['mem']['total']:.1f} GiB")
    if d['bat_pct'] is not None:
        rows.append(f"电池      {d['bat_pct']:.0f}% · {d['bat_status'] or ''}")
    if d['fan_rpm'] is not None:
        rows.append(f"风扇      {d['fan_rpm']:.0f} RPM")
    if d['governor']:
        rows.append(f"调频      {d['governor']} ({d['driver'] or '?'})")
    return '\n'.join(rows)


def main():
    ap = argparse.ArgumentParser(description='跨桌面环境的硬件状态行')
    ap.add_argument('-f', '--format', default='plain',
                    choices=['plain', 'waybar', 'polybar', 'i3blocks', 'json'])
    ap.add_argument('-w', '--watch', type=float, default=0, metavar='SEC',
                    help='常驻模式，每 SEC 秒输出一行')
    ap.add_argument('--interval', type=float, default=0.2, help='RAPL 差分窗口（秒）')
    ap.add_argument('--no-power', action='store_true')
    ap.add_argument('--no-freq', action='store_true')
    ap.add_argument('--no-load', action='store_true')
    ap.add_argument('--no-temp', action='store_true')
    ap.add_argument('--no-gpu', action='store_true')
    ap.add_argument('--no-fan', action='store_true')
    opts = ap.parse_args()

    # --no-xxx 反转为 opts.xxx，render() 只关心「要不要显示」
    for k in ('power', 'freq', 'load', 'temp', 'gpu', 'fan'):
        setattr(opts, k, not getattr(opts, f'no_{k}'))

    m = Monitor(window=opts.interval)
    m.sample()  # 预热：让 CPU 占用有差分基准

    while True:
        d = m.sample()
        print(render(d, opts.format, opts), flush=True)
        if not opts.watch:
            break
        time.sleep(max(0.2, opts.watch))


if __name__ == '__main__':
    try:
        main()
    except KeyboardInterrupt:
        sys.exit(0)
