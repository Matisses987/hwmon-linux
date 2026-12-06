#!/bin/sh
# swaybar 的 status_command：常驻输出 JSON
exec ~/.local/share/hwmon/hwmon.py -w 2 -f waybar
