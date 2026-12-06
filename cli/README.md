# hwmon.py — 跨桌面的硬件状态行

GNOME 那个 `hwmon@local` 扩展是**只给 GNOME Shell 用的**：它 import `resource:///org/gnome/shell/ui/*`、用 `St`/`Clutter` 画界面、挂在 `Main.panel` 上，换成 KDE、XFCE、sway、i3 都会直接加载失败。

但这个脚本把同一套数据采集逻辑抽出来重写成了**纯 Python 3 标准库**版本，只读 `/sys` 和 `/proc`，不 import 任何桌面库，所以任何 Linux 发行版 + 任何桌面/窗口管理器都能用。

## 为什么能通用

| 依赖 | 是否依赖桌面 |
|---|---|
| `/sys/class/hwmon/*/temp*_input`、`fan*_input` | 内核接口，与桌面无关 |
| `/sys/class/powercap/intel-rapl:*` | 内核接口 |
| `/sys/class/power_supply/BAT*` | 内核接口 |
| `/proc/stat`、`/proc/meminfo` | 内核接口 |
| `/sys/devices/system/cpu/*/cpufreq` | 内核接口 |
| Python 3 | 发行版自带，无第三方包 |

也就是说：**采集层通用，只有「显示层」绑桌面**。GNOME 用扩展，其它桌面用状态栏的 custom 模块调用本脚本。

## 用法

```bash
./hwmon.py                    # 5.3 W · 1.77 GHz · 10% · 68°C · GPU 22%
./hwmon.py -f waybar          # {"text": "...", "tooltip": "...", "class": "hwmon"}
./hwmon.py -f polybar         # 纯文本
./hwmon.py -f i3blocks        # 文本 + 短文本 + 颜色
./hwmon.py -f json            # 完整字段，自己拿去加工
./hwmon.py -w 2               # 常驻，每 2 秒一行（swaybar 用）
./hwmon.py --no-gpu --no-temp # 只留功耗和频率
```

## 接进各种状态栏

配置样例都在 `examples/`：

- **waybar**（Hyprland / sway 常用）：`examples/waybar.jsonc`，`interval: 2`，`return-type: "json"`，tooltip 自动带完整面板
- **polybar**（i3 / bspwm）：`examples/polybar.ini`
- **i3blocks**：`examples/i3blocks.conf`
- **swaybar**：`examples/swaybar.sh`（`status_command` 直接指向它）

KDE Plasma 的话不用这个脚本也行——它有原生「系统监视器」小组件；要用的话可以把 `hwmon.py -f plain` 塞进 Command Output 小组件。XFCE 用 GenMon 插件跑同样的命令。

## 字段

`-f json` 输出：

```json
{
  "total_w": 4.26, "total_source": "CPU+GPU",
  "rapl_w": 0.26, "gpu_w": 4.0,
  "bat_w": 0.0, "bat_pct": 100, "bat_status": "Full", "ac_online": null,
  "cpu_avg_mhz": 1856.3, "cpu_min_mhz": 1400, "cpu_max_mhz": 2100,
  "cpu_load": 9.9, "governor": "schedutil", "driver": "acpi-cpufreq",
  "cpu_temp": 66.5, "gpu_temp": 54.0, "nvme_temp": 38.9,
  "gpu_busy": 22, "gpu_mhz": 400,
  "mem": {"total": 14.8, "used": 8.3, "pct": 44},
  "fan_rpm": 4200
}
```

## 与 GNOME 扩展的差异

- 脚本每次调用都要读一遍 sysfs，`--interval` 默认 0.2 秒做 RAPL 差分，所以单次耗时约 0.2–0.3 秒；`interval: 2` 的状态栏完全够用。
- 没有曲线图（状态栏里画不了）；要趋势就看数字变化。
- 风扇转速同样需要 `thinkpad_acpi fan_control=1`（本机已配 `/etc/modprobe.d/thinkpad-fan.conf`）；别的品牌走 `dell_smm` / `asus` 等 hwmon 名，脚本已按名字兜底。
- RAPL 读权限：脚本以普通用户跑时读不到 `energy_uj`（root-only）。两种解法——沿用已有的 `rapl-readable.service`（本机已 enabled），或者给脚本加 `sudo` 白名单。没有 RAPL 时 `rapl_w` 为 null，整机功耗退回电池读数，功能不受影响。

## 装到别处

脚本无第三方依赖，复制过去即可：

```bash
scp hwmon.py user@host:~/.local/bin/hwmon
ssh user@host 'chmod +x ~/.local/bin/hwmon && ~/.local/bin/hwmon'
```

唯一要按机器改的是 hwmon 的传感器名（`k10temp` 是 AMD，Intel 是 `coretemp`，脚本里两个都试了）。
