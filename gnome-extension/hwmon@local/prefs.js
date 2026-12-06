// prefs.js — 设置界面（GNOME Shell 46+，libadwaita）
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences, gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class HwmonPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();

        const page = new Adw.PreferencesPage({
            title: _('通用'),
            icon_name: 'utilities-system-monitor-symbolic',
        });
        window.add(page);

        /* ---- 顶栏显示项 ---- */
        const panelGroup = new Adw.PreferencesGroup({
            title: _('顶栏显示'),
            description: _('勾选要在顶栏常驻的数值；鼠标滚轮可直接调节刷新间隔。'),
        });
        page.add(panelGroup);

        const switches = [
            ['show-icon', _('前置图标'), true],
            ['show-power', _('整机功耗'), true],
            ['show-cpu-freq', _('CPU 平均频率'), true],
            ['show-cpu-load', _('CPU 占用'), false],
            ['show-temp', _('CPU 温度'), false],
            ['show-gpu', _('GPU 占用'), false],
        ];

        for (const [key, title] of switches) {
            const row = new Adw.SwitchRow({title});
            settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
            panelGroup.add(row);
        }

        /* ---- 位置 ---- */
        const posRow = new Adw.ComboRow({
            title: _('顶栏位置'),
            subtitle: _('切换后需要重新加载扩展'),
            model: Gtk.StringList.new([_('右侧（系统区）'), _('左侧（活动区）')]),
        });
        const posValue = settings.get_string('panel-position');
        posRow.selected = posValue === 'left' ? 1 : 0;
        posRow.connect('notify::selected', () => {
            settings.set_string('panel-position', posRow.selected === 1 ? 'left' : 'right');
        });
        panelGroup.add(posRow);

        /* ---- 刷新与弹窗 ---- */
        const miscGroup = new Adw.PreferencesGroup({title: _('刷新与弹窗')});
        page.add(miscGroup);

        const intervalRow = new Adw.SpinRow({
            title: _('刷新间隔（秒）'),
            adjustment: new Gtk.Adjustment({
                lower: 1, upper: 30, step_increment: 1, page_increment: 5,
            }),
        });
        settings.bind('refresh-interval', intervalRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        miscGroup.add(intervalRow);

        const graphRow = new Adw.SwitchRow({title: _('弹窗中显示功耗曲线')});
        settings.bind('show-graph', graphRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        miscGroup.add(graphRow);

        /* ---- 关于 ---- */
        const aboutGroup = new Adw.PreferencesGroup({title: _('关于')});
        page.add(aboutGroup);
        aboutGroup.add(new Adw.ActionRow({
            title: _('HW Monitor'),
            subtitle: _('数据来源：/sys/class/hwmon、/sys/class/powercap（RAPL）、/sys/class/power_supply、/sys/devices/system/cpu/…/cpufreq'),
        }));
    }
}
