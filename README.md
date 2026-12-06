# hwmon — Linux 硬件状态监视（功耗 / CPU 频率 / 温度 / 风扇）

同一套 sysfs 采集逻辑的两种前端：

| 目录 | 形态 | 适用 |
|---|---|---|
| [`gnome-extension/`](gnome-extension/) | GNOME Shell 46+ 扩展 | GNOME 桌面，顶栏常驻 + 点击弹窗 + 功耗曲线 |
| [`cli/`](cli/) | Python 3 单文件脚本 | 任意 Linux / 任意桌面，喂给 waybar / polybar / i3blocks / swaybar |
| [`systemd/`](systemd/) | RAPL 读权限单元 | 让普通用户能读 CPU 封装功耗 |

![弹窗](docs/screenshots/popup.png)

## 为什么分两种

采集层（读 `/sys/class/hwmon`、`/sys/class/powercap`、`/sys/class/power_supply`、`/proc/stat`）与桌面无关，是通用的。
只有**显示层**绑桌面：GNOME 扩展 import `resource:///org/gnome/shell/ui/*`、用 `St`/`Clutter` 绘制，换 KDE/XFCE/sway 会直接加载失败。

所以：

- **GNOME 用户** → 装扩展，体验最完整（曲线、弹窗、偏好页、滚轮调刷新）
- **其它桌面** → 用 `cli/hwmon.py`，一行命令接进状态栏，功能项一个不少，只是没有图形曲线

## 显示什么

顶栏（GNOME）：`▤ 7.6 W · 1.44 GHz`

弹窗：

```
功耗曲线（近 4 分钟）
整机功耗        7.6 W (CPU+GPU)
CPU 封装功耗      3.6 W
GPU 功耗          4.0 W
CPU 频率       1.44 GHz
CPU 占用         9.9 %
CPU 温度          67 °C
GPU        17% · 200 MHz · 47 °C
内存      5.6 / 14.8 GiB (38%)
电池    99% · 4.2 W · Charging
风扇           3400 RPM
调频策略   schedutil (acpi-cpufreq)
```

命令行：`5.3 W · 1.77 GHz · 10% · 68°C · GPU 22%`

## 数据来源

| 项目 | 来源 |
|---|---|
| 整机功耗 | 电池放电时读 `power_supply/BAT*/power_now`（含屏幕/内存/风扇，最接近整机）；插电时退回 `RAPL + GPU` 合计 |
| CPU 封装功耗 | `powercap/intel-rapl:*/energy_uj` 差分，自动只用子域避免重复计数 |
| CPU 频率 | 每核 `cpufreq/scaling_cur_freq` 取均值 |
| CPU 占用 / 内存 | `/proc/stat`、`/proc/meminfo` |
| 温度 | `hwmon` 里的 `k10temp`（AMD）/ `coretemp`（Intel）、`amdgpu`、`nvme`、`acpitz` |
| GPU | `drm/card*/device/gpu_busy_percent`（AMD）、`amdgpu/power1_input` |
| 风扇 | `hwmon` 的 `thinkpad` / `dell_smm` / `asus` 的 `fan*_input` |

不依赖 `lm-sensors`，全部直读内核接口。

## 快速开始

### GNOME 扩展

```bash
git clone <this-repo> && cd hwmon-linux
./install.sh gnome
```

然后**注销重登**（GNOME 46 只在会话启动时扫一次扩展目录）。

详见 [`gnome-extension/README.md`](gnome-extension/README.md)。

### 命令行

```bash
./install.sh cli
hwmon                      # 5.3 W · 1.77 GHz · 10% · 68°C · GPU 22%
hwmon -f waybar            # {"text": "...", "tooltip": "...", "class": "hwmon"}
```

详见 [`cli/README.md`](cli/README.md)。

### RAPL 读权限

`energy_uj` 默认 root-only，普通用户读不到 CPU 封装功耗：

```bash
sudo cp systemd/rapl-readable.service /etc/systemd/system/
sudo systemctl enable --now rapl-readable.service
```

## 已知限制

- **风扇转速**需要厂商驱动放开：ThinkPad 要 `options thinkpad_acpi fan_control=1`（`/etc/modprobe.d/thinkpad-fan.conf`），否则 EC 不回报 RPM，恒为 0。
- **插电时**电池处于 Charging，`power_now` 反映充电功率而非整机消耗，此时整机功耗行退化为 `RAPL + GPU`，会低估（不含屏幕/内存/风扇），弹窗标注 `(CPU+GPU)`。
- **GPU 占用**读 `gpu_busy_percent`，AMD 专用；NVIDIA 需另走 `nvidia-smi`。
- **改扩展代码后必须注销重登**：GNOME 46 用 `import(extensionJs.get_uri())` 加载，ES module 按 URL 缓存，`disable/enable` 仍跑旧模块。

## 实测环境

Ubuntu 24.04.5 LTS · GNOME Shell 46.0 · Wayland · ThinkPad X13 Gen 1 · Ryzen 5 PRO 4650U · 12 线程

## 卸载

```bash
./install.sh --uninstall
```

## License

MIT
