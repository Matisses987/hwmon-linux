#!/usr/bin/env bash
# hwmon-linux 安装脚本
#
#   ./install.sh gnome        安装 GNOME Shell 扩展
#   ./install.sh cli          安装命令行版到 ~/.local/bin/hwmon
#   ./install.sh rapl         安装 RAPL 读权限 systemd 单元（需要 sudo）
#   ./install.sh all          以上全装
#   ./install.sh --uninstall  全部卸载
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
EXT_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions"
BIN_DIR="$HOME/.local/bin"
UUID="hwmon@local"

c_ok()   { printf '\033[32m✓\033[0m %s\n' "$*"; }
c_warn() { printf '\033[33m!\033[0m %s\n' "$*"; }
c_err()  { printf '\033[31m✗\033[0m %s\n' "$*" >&2; }

install_gnome() {
    command -v gnome-shell >/dev/null || { c_err "未找到 gnome-shell，这不是 GNOME 桌面"; return 1; }
    mkdir -p "$EXT_DIR"
    rm -rf "$EXT_DIR/$UUID"
    cp -r "$HERE/gnome-extension/$UUID" "$EXT_DIR/$UUID"
    glib-compile-schemas "$EXT_DIR/$UUID/schemas" 2>/dev/null || c_warn "glib-compile-schemas 失败，设置页可能打不开"
    chmod 644 "$EXT_DIR/$UUID"/schemas/*.xml
    c_ok "扩展已安装到 $EXT_DIR/$UUID"

    # 注册到 enabled-extensions
    cur=$(gsettings get org.gnome.shell enabled-extensions 2>/dev/null || echo "@as []")
    if [[ "$cur" != *"'$UUID'"* ]]; then
        gsettings set org.gnome.shell enabled-extensions \
            "$(python3 - "$cur" "$UUID" <<'PY'
import sys, ast
cur, uuid = sys.argv[1], sys.argv[2]
cur = cur.replace('@as ', '')
try:
    lst = ast.literal_eval(cur)
except Exception:
    lst = []
if uuid not in lst:
    lst.append(uuid)
print(str(lst).replace('"', "'"))
PY
)"
        c_ok "已加入 enabled-extensions"
    else
        c_ok "enabled-extensions 里已有 $UUID"
    fi

    if gnome-extensions info "$UUID" >/dev/null 2>&1; then
        c_ok "当前会话已识别该扩展"
    else
        c_warn "当前会话尚未识别——GNOME 只在登录时扫描扩展目录，请注销重登"
    fi
}

install_cli() {
    mkdir -p "$BIN_DIR"
    install -m 755 "$HERE/cli/hwmon.py" "$BIN_DIR/hwmon"
    c_ok "命令行版已安装到 $BIN_DIR/hwmon"
    case ":$PATH:" in
        *":$BIN_DIR:"*) ;;
        *) c_warn "$BIN_DIR 不在 PATH 里，请加进 ~/.bashrc: export PATH=\"\$HOME/.local/bin:\$PATH\"" ;;
    esac
    "$BIN_DIR/hwmon" || c_warn "首次运行失败，检查 /sys 是否可读"
}

install_rapl() {
    [[ $EUID -eq 0 ]] || { c_err "需要 root：sudo ./install.sh rapl"; return 1; }
    install -m 644 "$HERE/systemd/rapl-readable.service" /etc/systemd/system/
    systemctl daemon-reload
    systemctl enable --now rapl-readable.service
    c_ok "rapl-readable.service 已启用（$(systemctl is-active rapl-readable.service)）"
    if [[ -r /sys/class/powercap/intel-rapl:0/energy_uj ]]; then
        c_ok "energy_uj 现在可读"
    else
        c_warn "energy_uj 仍不可读——这台机器可能没有 RAPL"
    fi
}

uninstall_all() {
    if [[ -d "$EXT_DIR/$UUID" ]]; then
        gnome-extensions disable "$UUID" 2>/dev/null || true
        rm -rf "$EXT_DIR/$UUID"
        c_ok "已移除扩展"
    fi
    if [[ -f "$BIN_DIR/hwmon" ]]; then
        rm -f "$BIN_DIR/hwmon"
        c_ok "已移除 $BIN_DIR/hwmon"
    fi
    if [[ -f /etc/systemd/system/rapl-readable.service ]]; then
        sudo systemctl disable --now rapl-readable.service 2>/dev/null || true
        sudo rm -f /etc/systemd/system/rapl-readable.service
        sudo systemctl daemon-reload
        c_ok "已移除 rapl-readable.service"
    fi
    c_warn "注销重登后扩展才会从顶栏消失"
}

case "${1:-}" in
    gnome)      install_gnome ;;
    cli)        install_cli ;;
    rapl)       install_rapl ;;
    all)        install_gnome; install_cli; c_warn "RAPL 需单独跑：sudo ./install.sh rapl" ;;
    --uninstall|uninstall) uninstall_all ;;
    *)
        cat <<EOF
用法: $0 {gnome|cli|rapl|all|--uninstall}

  gnome        安装 GNOME Shell 扩展（装完需注销重登）
  cli          安装命令行版到 ~/.local/bin/hwmon
  rapl         安装 RAPL 读权限 systemd 单元（需 sudo）
  all          gnome + cli
  --uninstall  全部卸载
EOF
        exit 1 ;;
esac
