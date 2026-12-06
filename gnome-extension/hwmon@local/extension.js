// extension.js — GNOME Shell 46+ ESM 扩展
import GObject from 'gi://GObject';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {Extension, gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

import {Sampler} from './monitor.js';

const HISTORY = 120;

/* ---------- 一个「左标签 / 右数值」的菜单行 ---------- */
const StatRow = GObject.registerClass(
class StatRow extends PopupMenu.PopupBaseMenuItem {
    _init(title, iconName) {
        super._init({reactive: false, can_focus: false});

        const box = new St.BoxLayout({
            vertical: false,
            x_expand: true,
            style_class: 'hwmon-row',
        });
        this.add_child(box);

        if (iconName) {
            box.add_child(new St.Icon({
                icon_name: iconName,
                style_class: 'popup-menu-icon hwmon-row-icon',
                y_align: Clutter.ActorAlign.CENTER,
            }));
        }

        this._title = new St.Label({
            text: title,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'hwmon-row-title',
        });
        box.add_child(this._title);

        this._value = new St.Label({
            text: '—',
            y_align: Clutter.ActorAlign.CENTER,
            x_align: Clutter.ActorAlign.END,
            style_class: 'hwmon-row-value',
        });
        box.add_child(this._value);
    }

    setValue(text) {
        if (this._value.text !== text)
            this._value.text = text;
    }

    setSubLabel(text) {
        this._title.text = text;
    }
});

/* ---------- 功耗曲线 ---------- */
const PowerGraph = GObject.registerClass(
class PowerGraph extends St.DrawingArea {
    _init() {
        super._init({
            style_class: 'hwmon-graph',
            x_expand: true,
            height: 56,
            reactive: false,
        });
        this._history = [];
        this.connect('repaint', this._onRepaint.bind(this));
    }

    setHistory(arr) {
        this._history = arr.slice(-HISTORY);
        this.queue_repaint();
    }

    _onRepaint() {
        const cr = this.get_context();
        const [w, h] = this.get_surface_size();
        if (w <= 0 || h <= 0) {
            cr.$dispose();
            return;
        }

        // 用主题前景色派生，浅色/深色主题下都可见
        let fg = {r: 0.5, g: 0.5, b: 0.5};
        try {
            const c = this.get_theme_node().get_color('color');
            fg = {r: c.red / 255, g: c.green / 255, b: c.blue / 255};
        } catch (e) {
            // 主题节点不可用时退回中性灰
        }

        // 背景
        cr.setSourceRGBA(fg.r, fg.g, fg.b, 0.06);
        cr.rectangle(0, 0, w, h);
        cr.fill();

        const data = this._history;
        if (data.length < 2) {
            cr.$dispose();
            return;
        }

        const max = Math.max(5, ...data) * 1.15;
        // 采样点不足时按现有数据均分整幅宽度，避免曲线挤在右侧一小块
        const stepX = w / Math.max(1, data.length - 1);
        const x0 = 0;

        // 网格线
        cr.setLineWidth(1);
        cr.setSourceRGBA(fg.r, fg.g, fg.b, 0.14);
        for (let i = 1; i < 3; i++) {
            const y = (h / 3) * i;
            cr.moveTo(0, y);
            cr.lineTo(w, y);
        }
        cr.stroke();

        // 面积
        const pts = data.map((v, i) => [x0 + i * stepX, h - (v / max) * h]);
        cr.setSourceRGBA(0.21, 0.52, 1.0, 0.18);
        cr.moveTo(pts[0][0], h);
        for (const [x, y] of pts)
            cr.lineTo(x, y);
        cr.lineTo(pts[pts.length - 1][0], h);
        cr.closePath();
        cr.fill();

        // 折线
        cr.setSourceRGBA(0.21, 0.52, 1.0, 0.95);
        cr.setLineWidth(1.6);
        cr.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i++)
            cr.lineTo(pts[i][0], pts[i][1]);
        cr.stroke();

        // 当前点
        const [lx, ly] = pts[pts.length - 1];
        cr.setSourceRGBA(0.21, 0.52, 1.0, 1);
        cr.arc(lx, Math.max(2, ly), 2.4, 0, Math.PI * 2);
        cr.fill();

        cr.$dispose();
    }
});

/* ---------- 顶栏按钮 ---------- */
const Indicator = GObject.registerClass(
class Indicator extends PanelMenu.Button {
    _init(sampler, settings, uuid) {
        super._init(0.0, 'HW Monitor', false);

        this._sampler = sampler;
        this._settings = settings;
        this.uuid = uuid;
        this._history = [];
        this._timer = 0;
        this._busy = false;

        const box = new St.BoxLayout({
            style_class: 'panel-status-indicators-box hwmon-panel',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.add_child(box);

        this._icon = new St.Icon({
            icon_name: 'utilities-system-monitor-symbolic',
            style_class: 'system-status-icon hwmon-panel-icon',
            y_align: Clutter.ActorAlign.CENTER,
        });
        box.add_child(this._icon);

        this._powerLabel = new St.Label({
            text: '',
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'hwmon-panel-label',
        });
        box.add_child(this._powerLabel);

        this._freqLabel = new St.Label({
            text: '',
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'hwmon-panel-label hwmon-panel-sub',
        });
        box.add_child(this._freqLabel);

        this._loadLabel = new St.Label({
            text: '',
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'hwmon-panel-label hwmon-panel-sub',
        });
        box.add_child(this._loadLabel);

        this._tempLabel = new St.Label({
            text: '',
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'hwmon-panel-label hwmon-panel-sub',
        });
        box.add_child(this._tempLabel);

        this._gpuLabel = new St.Label({
            text: '',
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'hwmon-panel-label hwmon-panel-sub',
        });
        box.add_child(this._gpuLabel);

        this._buildMenu();
        this._applySettings();
        this._settings.connectObject(
            'changed', () => this._applySettings(),
            this);

        this.connectObject('scroll-event', (actor, event) => {
            const dir = event.get_scroll_direction();
            if (dir === Clutter.ScrollDirection.UP)
                this._settings.set_uint('refresh-interval',
                    Math.min(30, this._settings.get_uint('refresh-interval') + 1));
            else if (dir === Clutter.ScrollDirection.DOWN)
                this._settings.set_uint('refresh-interval',
                    Math.max(1, this._settings.get_uint('refresh-interval') - 1));
            return Clutter.EVENT_STOP;
        }, this);

        // 点击菜单时立刻刷新一次
        this.menu.connectObject('open-state-changed', (m, open) => {
            if (open) {
                this._refresh();
                this._graph.setHistory(this._history);
            }
        }, this);
    }

    _buildMenu() {
        this._graph = new PowerGraph();
        this._graphItem = new PopupMenu.PopupBaseMenuItem({
            reactive: false,
            can_focus: false,
            style_class: 'hwmon-graph-item',
        });
        this._graphItem.add_child(this._graph);
        this.menu.addMenuItem(this._graphItem);

        this._graphCaption = new PopupMenu.PopupMenuItem(_('功耗曲线'), {
            reactive: false,
            can_focus: false,
            style_class: 'hwmon-caption',
        });
        this.menu.addMenuItem(this._graphCaption);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._rows = {
            total: new StatRow('整机功耗', 'battery-good-symbolic'),
            cpuPkg: new StatRow('CPU 封装功耗', 'cpu-symbolic'),
            gpuPwr: new StatRow('GPU 功耗', 'video-display-symbolic'),
            freq: new StatRow('CPU 频率', 'power-profile-performance-symbolic'),
            load: new StatRow('CPU 占用', 'utilities-system-monitor-symbolic'),
            cpuTemp: new StatRow('CPU 温度', 'temperature-symbolic'),
            gpu: new StatRow('GPU', 'video-display-symbolic'),
            mem: new StatRow('内存', 'drive-harddisk-symbolic'),
            battery: new StatRow('电池', 'battery-good-symbolic'),
            fan: new StatRow('风扇', 'airplane-mode-symbolic'),
            governor: new StatRow('调频策略', 'preferences-system-symbolic'),
        };

        for (const key of ['total', 'cpuPkg', 'gpuPwr', 'freq', 'load', 'cpuTemp', 'gpu', 'mem', 'battery', 'fan', 'governor'])
            this.menu.addMenuItem(this._rows[key]);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this.menu.addAction(_('刷新间隔 +1s'), () => {
            this._settings.set_uint('refresh-interval',
                Math.min(30, this._settings.get_uint('refresh-interval') + 1));
        });
        this.menu.addAction(_('立即刷新'), () => this._refresh());
        this.menu.addAction(_('设置…'), () => {
            Main.extensionManager.openExtensionPrefs(this.uuid, '', {});
        });
    }

    _applySettings() {
        const s = this._settings;
        this._icon.visible = s.get_boolean('show-icon');
        this._powerLabel.visible = s.get_boolean('show-power');
        this._freqLabel.visible = s.get_boolean('show-cpu-freq');
        this._loadLabel.visible = s.get_boolean('show-cpu-load');
        this._tempLabel.visible = s.get_boolean('show-temp');
        this._gpuLabel.visible = s.get_boolean('show-gpu');
        this._graphItem.visible = s.get_boolean('show-graph');
        this._graphCaption.visible = s.get_boolean('show-graph');
        const winSec = HISTORY * Math.max(1, s.get_uint('refresh-interval'));
        const span = winSec >= 60
            ? `${(winSec / 60).toFixed(winSec % 60 ? 1 : 0)} 分钟`
            : `${winSec} 秒`;
        this._graphCaption.label.text = _('功耗曲线（近 %s）').replace('%s', span);

        this._restartTimer();
        this._refresh();
    }

    _restartTimer() {
        if (this._timer) {
            GLib.source_remove(this._timer);
            this._timer = 0;
        }
        const interval = Math.max(1, this._settings.get_uint('refresh-interval'));
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, interval, () => {
            this._refresh();
            return GLib.SOURCE_CONTINUE;
        });
    }

    async _refresh() {
        if (this._busy)
            return;
        this._busy = true;
        try {
            const d = await this._sampler.sample();
            this._render(d);
        } catch (e) {
            logError(e, 'hwmon: sample failed');
        } finally {
            this._busy = false;
        }
    }

    _fmtW(v) {
        if (v === null || v === undefined)
            return '—';
        return `${v.toFixed(1)} W`;
    }

    _fmtTemp(v) {
        if (v === null || v === undefined)
            return '—';
        return `${v.toFixed(0)} °C`;
    }

    _render(d) {
        // 顶栏
        if (this._powerLabel.visible)
            this._powerLabel.text = d.totalW === null ? '— W' : `${d.totalW.toFixed(1)} W`;
        if (this._freqLabel.visible)
            this._freqLabel.text = d.cpuAvgMHz === null ? '' : `· ${(d.cpuAvgMHz / 1000).toFixed(2)} GHz`;
        if (this._loadLabel.visible)
            this._loadLabel.text = d.cpuLoad === null ? '' : `· ${d.cpuLoad.toFixed(0)}%`;
        if (this._tempLabel.visible)
            this._tempLabel.text = d.cpuTemp === null ? '' : `· ${d.cpuTemp.toFixed(0)}°C`;
        if (this._gpuLabel.visible)
            this._gpuLabel.text = d.gpuBusy === null ? '' : `· GPU ${d.gpuBusy}%`;

        // 曲线历史
        if (d.totalW !== null)
            this._history.push(d.totalW);
        if (this._history.length > HISTORY)
            this._history.shift();
        if (this._graph.visible)
            this._graph.setHistory(this._history);

        // 菜单
        const r = this._rows;
        r.total.setValue(`${this._fmtW(d.totalW)}${d.totalSource ? `  (${d.totalSource})` : ''}`);
        r.cpuPkg.setValue(this._fmtW(d.raplW));
        r.gpuPwr.setValue(this._fmtW(d.gpuW));

        if (d.cpuAvgMHz !== null)
            r.freq.setValue(`${(d.cpuAvgMHz / 1000).toFixed(2)} GHz`);
        else
            r.freq.setValue('—');

        r.load.setValue(d.cpuLoad === null ? '—' : `${d.cpuLoad.toFixed(1)} %`);
        r.cpuTemp.setValue(this._fmtTemp(d.cpuTemp));
        r.gpu.setValue(
            `${d.gpuBusy === null ? '—' : `${d.gpuBusy}%`}  ·  ${d.gpuFreqMHz === null ? '—' : `${d.gpuFreqMHz.toFixed(0)} MHz`}  ·  ${this._fmtTemp(d.gpuTemp)}`);
        r.mem.setValue(d.memPct === null ? '—' :
            `${d.memUsed.toFixed(1)} / ${d.memTotal.toFixed(1)} GiB  (${d.memPct.toFixed(0)}%)`);
        r.battery.setValue(d.batW === null ? '—' :
            `${d.batCapacity ?? '—'}%  ·  ${this._fmtW(d.batW)}  ·  ${d.batStatus ?? ''}`);
        // fan_control=N 时（本机默认）EC 不回报转速，读数恒为 0
        r.fan.setValue(d.fanRpm === null ? '—'
            : d.fanRpm === 0 ? '0 RPM（自动/停转）' : `${d.fanRpm} RPM`);
        r.governor.setValue(`${d.governor ?? '—'}${d.driver ? `  (${d.driver})` : ''}`);

        // 用核心频率给顶栏加个提示
        if (d.perCoreMHz && d.perCoreMHz.length) {
            const hex = d.perCoreMHz.map(v => v === null ? '--' : v.toFixed(0)).join(' ');
            this._icon.tooltip_text = `${_('每核频率 (MHz)')}: ${hex}`;
        }
    }

    destroy() {
        if (this._timer) {
            GLib.source_remove(this._timer);
            this._timer = 0;
        }
        this._settings.disconnectObject(this);
        this.menu.disconnectObject(this);
        this.disconnectObject(this);
        super.destroy();
    }
});

export default class HwmonExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._sampler = new Sampler();
        this._indicator = new Indicator(this._sampler, this._settings, this.uuid);

        const pos = this._settings.get_string('panel-position');
        Main.panel.addToStatusArea(this.uuid, this._indicator, 0, pos === 'left' ? 'left' : 'right');

        this._sampler.warmup().then(() => this._indicator._refresh()).catch(e => logError(e));
    }

    disable() {
        this._indicator?.destroy();
        this._indicator = null;
        this._sampler = null;
        this._settings = null;
    }
}
