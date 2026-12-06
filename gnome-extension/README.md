# hwmon@local — GNOME Shell 扩展

GNOME Shell 46+ 扩展，在顶栏右上角显示实时整机功耗与 CPU 平均频率，点开弹窗看完整硬件面板。

> 其它桌面（KDE / XFCE / sway / i3）请用 [`../cli/hwmon.py`](../cli/)。

适配环境：Ubuntu 24.04 + GNOME Shell 46（Wayland），在 ThinkPad X13 Gen 1 / Ryzen 5 PRO 4650U 上实测通过。

## 显示内容

顶栏：图标 + `17.9 W · 1.96 GHz`（鼠标滚轮可直接调刷新间隔）

弹窗：

| 行 | 数据来源 |
|---|---|
| 整机功耗 | 电池放电功率 `power_now`（含屏/内存/风扇，最接近整机），插电时退回 RAPL+GPU 合计（标注 CPU+GPU） |
| CPU 封装功耗 | RAPL `intel-rapl:0/energy_uj` 差分（自动只用子域，避免重复计数） |
| GPU 功耗 | amdgpu `power1_input` |
| CPU 频率 | 12 核 `scaling_cur_freq` 均值，只显示实时值 |
| CPU 占用 / 内存 / 电池 / 风扇 / 温度 | `/proc/stat`、`/proc/meminfo`、`power_supply/BAT0`、`hwmon thinkpad`、`k10temp`/`amdgpu`/`nvme` |
| 调频策略 | `scaling_governor` + `scaling_driver` |
| 功耗曲线 | 最近 120 个采样点的面积图，标题按 120×刷新间隔 自动显示「近 N 秒 / 近 N 分钟」 |

全部直读 sysfs，不依赖 lm-sensors，采样走 `Gio.File.load_contents_async`，不阻塞主线程。

## 安装

```bash
../install.sh gnome      # 复制到 ~/.local/share/gnome-shell/extensions/ 并编译 schema
```

或手动：

```bash
cp -r hwmon@local ~/.local/share/gnome-shell/extensions/
glib-compile-schemas ~/.local/share/gnome-shell/extensions/hwmon@local/schemas/
```

RAPL 读权限见 [`../systemd/`](../systemd/)——没有它，CPU 封装功耗那一行是空的。

## 系统级改动（两处）

| 改动 | 目的 | 回滚 |
|---|---|---|
| `/etc/systemd/system/rapl-readable.service` | 开机把 `/sys/class/powercap/*/energy_uj` chmod 0444，否则普通用户读不到 CPU 封装功耗 | `sudo systemctl disable --now rapl-readable.service` |
| `/etc/modprobe.d/thinkpad-fan.conf`（`options thinkpad_acpi fan_control=1`） | 让 EC 回报风扇转速（默认 `fan_control=N` 时恒为 0） | 删除该文件后 `sudo modprobe -r thinkpad_acpi && sudo modprobe thinkpad_acpi` |

注意 `fan_control=1` 同时会打开手动控速接口（`echo level full-speed > /proc/acpi/ibm/fan`），不用它就不会影响散热策略；介意的话可以删掉这行，代价是风扇那一行显示「—」。

## 启用（重启后要做的一步）

GNOME 46 的 ExtensionManager 只在会话启动时扫一次扩展目录，新装的扩展当场不可见，`gnome-extensions enable` 会报「扩展不存在」。**注销重登或重启一次**即可，登录后扩展自动 ACTIVE，顶栏出现 `17.9 W · 1.96 GHz`。

验证：

```bash
gnome-extensions info hwmon@local   # 状态应为 ACTIVE
```

没出现就：

```bash
gnome-extensions enable hwmon@local
```

**改代码后必须注销重登**：GNOME 46 的 ExtensionSystem 用 `import(extensionJs.get_uri())` 加载，ES module 按 URL 缓存（源码注释 "Extensions can only be imported once"），所以 `gnome-extensions disable/enable` 只会重建 state 对象、仍跑旧模块。

## 设置

弹窗底部「设置…」打开偏好页（libadwaita）：

- 顶栏显示：图标 / 功耗 / 频率 / 占用 / 温度 / GPU 六项独立开关
- 顶栏位置：左 / 中 / 右
- 刷新间隔：1–30 秒（默认 2 秒）
- 功耗曲线开关

## 截图

- 顶栏胶囊：`screenshots/panel.png`
- 弹窗全貌：`screenshots/popup.png`

## 文件

| 文件 | 作用 |
|---|---|
| `metadata.json` | 扩展描述，shell-version 46–49 |
| `extension.js` | 顶栏按钮、弹窗、StatRow、PowerGraph(`St.DrawingArea` + cairo)、Extension 入口 |
| `monitor.js` | `Sampler` 数据层，async 读 sysfs，返回功耗/频率/温度/内存等字段 |
| `prefs.js` | `ExtensionPreferences` 偏好页 |
| `stylesheet.css` | 只继承主题色（不硬编码颜色，浅色/深色主题都可用） |
| `schemas/` | GSettings schema（编译产物由 install.sh 生成） |

## 已知限制

- `current_now` 在某些内核上返回 EINVAL，故功耗用 `power_now`，电池百分比用 `capacity`。
- 插电时电池处于 Charging，`power_now` 反映的是充电功率而非整机消耗，此时整机功耗行退化为 `RAPL + GPU` 合计，弹窗标注「(CPU+GPU)」——这是低估，不含屏幕/内存/风扇。
- 风扇转速需要 `thinkpad_acpi fan_control=1`（见下），否则 EC 不回报 RPM，恒为 0。
- GPU 占用读 `card1/device/gpu_busy_percent`（AMD 专用接口）。
- 卸载：`gnome-extensions disable hwmon@local && rm -rf ~/.local/share/gnome-shell/extensions/hwmon@local`，再 `sudo systemctl disable --now rapl-readable.service`。
