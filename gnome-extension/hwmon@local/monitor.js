// monitor.js — 纯数据层，不依赖 GNOME Shell，可用 gjs 单独测试
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

const HWMON = '/sys/class/hwmon';
const POWERCAP = '/sys/class/powercap';

function loadText(path) {
    return new Promise(resolve => {
        Gio.File.new_for_path(path).load_contents_async(null, (f, res) => {
            try {
                const [, contents] = f.load_contents_finish(res);
                resolve(new TextDecoder().decode(contents).trim());
            } catch (e) {
                resolve(null);
            }
        });
    });
}

function loadNum(path) {
    return loadText(path).then(t => {
        if (t === null || t === '')
            return null;
        const n = Number(t.split('\n')[0].trim());
        return Number.isFinite(n) ? n : null;
    });
}

const exists = p => Gio.File.new_for_path(p).query_exists(null);

/** name -> hwmon 目录 */
function mapHwmon() {
    const map = new Map();
    for (let i = 0; i < 32; i++) {
        const dir = `${HWMON}/hwmon${i}`;
        if (!exists(`${dir}/name`))
            continue;
        try {
            const [ok, bytes] = Gio.File.new_for_path(`${dir}/name`).load_contents(null);
            if (ok)
                map.set(new TextDecoder().decode(bytes).trim(), dir);
        } catch (e) {
            void e;
        }
    }
    return map;
}

/**
 * ThinkPad 的 thinkpad_acpi 通常把真实转速放在 fan1_input，
 * 某些型号才用 fan2_input：两个都试，取第一个非 null。
 */
async function fanRpmOf(dir) {
    if (!dir) return null;
    for (let i = 1; i <= 2; i++) {
        const v = await loadNum(`${dir}/fan${i}_input`);
        if (v !== null)
            return v;
    }
    return null;
}

async function hwPower(dir) {
    if (!dir) return null;
    for (let i = 1; i <= 4; i++) {
        const v = await loadNum(`${dir}/power${i}_input`);
        if (v !== null) return v / 1e6;
    }
    return null;
}

async function hwTemp(dir, index = 1) {
    if (!dir) return null;
    const v = await loadNum(`${dir}/temp${index}_input`);
    return v === null ? null : v / 1000;
}

async function hwFreqMHz(dir) {
    if (!dir) return null;
    for (let i = 1; i <= 2; i++) {
        const v = await loadNum(`${dir}/freq${i}_input`);
        if (v) return v / 1e6;
    }
    return null;
}

/** RAPL 能量域：先列 package，再列出它的子域（core/uncore） */
function raplDomains() {
    const out = [];
    for (let i = 0; i < 8; i++) {
        const base = `${POWERCAP}/intel-rapl:${i}`;
        if (!exists(`${base}/energy_uj`))
            continue;
        out.push(base);
        for (let j = 0; j < 4; j++) {
            const sub = `${base}/intel-rapl:${i}:${j}`;
            if (exists(`${sub}/energy_uj`))
                out.push(sub);
        }
    }
    // 若某个 package 有子域，则只用子域（子域已包含 package 全部能量中的大部分）
    const subs = out.filter(d => d.split(':').length === 3);
    return subs.length ? subs : out;
}

async function raplMeta() {
    const list = [];
    for (const dir of raplDomains()) {
        list.push({
            dir,
            max: (await loadNum(`${dir}/max_energy_range_uj`)) ?? 262143328850,
        });
    }
    return list;
}

async function cpuTimes() {
    const t = await loadText('/proc/stat');
    if (!t) return null;
    const nums = t.split('\n')[0].trim().split(/\s+/).slice(1).map(Number);
    return {idle: nums[3] + (nums[4] || 0), total: nums.reduce((a, b) => a + b, 0)};
}

async function meminfo() {
    const t = await loadText('/proc/meminfo');
    if (!t) return null;
    const get = key => {
        const m = t.match(new RegExp(`^${key}:\\s+(\\d+)`, 'm'));
        return m ? Number(m[1]) : null;
    };
    const total = get('MemTotal');
    const avail = get('MemAvailable');
    if (!total || avail === null) return null;
    return {total, avail};
}

async function battery() {
    for (let i = 0; i < 4; i++) {
        const base = `/sys/class/power_supply/BAT${i}`;
        if (!exists(`${base}/capacity`))
            continue;
        const [power, status, capacity, voltage, current] = await Promise.all([
            loadNum(`${base}/power_now`),
            loadText(`${base}/status`),
            loadNum(`${base}/capacity`),
            loadNum(`${base}/voltage_now`),
            loadNum(`${base}/current_now`),
        ]);
        let watts = power === null ? null : power / 1e6;
        let currentA = current === null ? null : current / 1e6;
        if (watts === null && voltage !== null && current !== null)
            watts = (voltage / 1e6) * currentA;
        return {watts, status, capacity, voltage: voltage === null ? null : voltage / 1e6, currentA};
    }
    return null;
}

async function acOnline() {
    for (let i = 0; i < 4; i++) {
        const v = await loadNum(`/sys/class/power_supply/AC${i}/online`);
        if (v !== null) return v === 1;
    }
    return null;
}

async function coreFreqs(count) {
    const jobs = [];
    for (let i = 0; i < count; i++) {
        jobs.push((async () => {
            const base = `/sys/devices/system/cpu/cpu${i}/cpufreq`;
            for (const f of ['scaling_cur_freq', 'cpuinfo_cur_freq']) {
                const v = await loadNum(`${base}/${f}`);
                if (v) return v / 1000;
            }
            return null;
        })());
    }
    return Promise.all(jobs);
}

async function freqLimits() {
    const base = '/sys/devices/system/cpu/cpu0/cpufreq';
    const [gov, driver, online] = await Promise.all([
        loadText(`${base}/scaling_governor`),
        loadText(`${base}/scaling_driver`),
        loadText('/sys/devices/system/cpu/online'),
    ]);
    return { governor: gov, driver, online };
}

async function gpuBusy() {
    for (let c = 0; c < 4; c++) {
        const v = await loadNum(`/sys/class/drm/card${c}/device/gpu_busy_percent`);
        if (v !== null) return v;
    }
    return null;
}

export class Sampler {
    constructor() {
        this._hw = mapHwmon();
        this._rapl = [];
        this._prevRapl = new Map();
        this._prevCpu = null;
        this._prevTs = 0;
        this._cpuCount = GLib.get_num_processors();
    }

    async warmup() {
        this._rapl = await raplMeta();
        this._prevTs = GLib.get_monotonic_time();
        this._prevCpu = await cpuTimes();
        for (const r of this._rapl)
            this._prevRapl.set(r.dir, await loadNum(`${r.dir}/energy_uj`));
    }

    async sample() {
        const now = GLib.get_monotonic_time();
        const dt = (now - this._prevTs) / 1e6;
        this._prevTs = now;

        const cpu = await cpuTimes();
        let cpuLoad = null;
        if (cpu && this._prevCpu) {
            const dTotal = cpu.total - this._prevCpu.total;
            const dIdle = cpu.idle - this._prevCpu.idle;
            if (dTotal > 0)
                cpuLoad = Math.max(0, Math.min(100, (1 - dIdle / dTotal) * 100));
        }
        this._prevCpu = cpu;

        // RAPL 差分功率
        let raplW = null;
        if (this._rapl.length && dt > 0) {
            let sum = 0;
            let got = 0;
            for (const r of this._rapl) {
                const cur = await loadNum(`${r.dir}/energy_uj`);
                const prev = this._prevRapl.get(r.dir);
                if (cur !== null)
                    this._prevRapl.set(r.dir, cur);
                if (cur === null || prev === null || prev === undefined)
                    continue;
                let d = cur - prev;
                if (d < 0) d += r.max;
                sum += (d / 1e6) / dt;
                got++;
            }
            if (got) raplW = sum;
        }

        const gpuDir = this._hw.get('amdgpu') || this._hw.get('nouveau') || this._hw.get('i915') || null;
        const cpuSensorDir = this._hw.get('k10temp') || this._hw.get('coretemp') || null;
        const tpDir = this._hw.get('thinkpad') || null;

        const [freqs, limits, mem, bat, ac, gpuW, gpuUse, cpuT, gpuT, nvmeT, gpuMHz, fan, fanRpm] =
            await Promise.all([
                coreFreqs(this._cpuCount),
                freqLimits(),
                meminfo(),
                battery(),
                acOnline(),
                hwPower(gpuDir),
                gpuBusy(),
                hwTemp(cpuSensorDir),
                hwTemp(gpuDir),
                hwTemp(this._hw.get('nvme')),
                hwFreqMHz(gpuDir),
                hwTemp(this._hw.get('acpitz'), 1),
                fanRpmOf(tpDir),
            ]);

        const valid = freqs.filter(v => v !== null);
        const avgMHz = valid.length ? valid.reduce((a, b) => a + b, 0) / valid.length : null;

        // 整机功耗：电池放电时最准（含屏/内存/风扇）；插电时用 CPU package + GPU
        let totalW = null;
        let totalSource = null;
        if (bat && bat.watts !== null && bat.watts > 0.05 && bat.status === 'Discharging') {
            totalW = bat.watts;
            totalSource = '电池';
        } else if (raplW !== null) {
            totalW = raplW + (gpuW ?? 0);
            totalSource = 'CPU+GPU';
        } else if (bat && bat.watts !== null) {
            totalW = bat.watts;
            totalSource = '电池';
        }

        return {
            totalW, totalSource, raplW, gpuW,
            batW: bat ? bat.watts : null,
            batStatus: bat ? bat.status : null,
            batCapacity: bat ? bat.capacity : null,
            batCurrent: bat ? bat.currentA : null,
            batVoltage: bat ? bat.voltage : null,
            acOnline: ac,
            cpuLoad, cpuAvgMHz: avgMHz, perCoreMHz: freqs,
            governor: limits.governor, driver: limits.driver,
            cpuTemp: cpuT, gpuTemp: gpuT, nvmeTemp: nvmeT,
            caseTemp: fan,
            gpuBusy: gpuUse, gpuFreqMHz: gpuMHz,
            memPct: mem ? (1 - mem.avail / mem.total) * 100 : null,
            memUsed: mem ? (mem.total - mem.avail) / 1024 ** 2 : null,
            memTotal: mem ? mem.total / 1024 ** 2 : null,
            fanRpm: fanRpm,
            timestamp: GLib.get_monotonic_time(),
        };
    }
}
