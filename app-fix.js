// app-fix.js : load AFTER app.js. Remove the <script> line to undo.

// ติดตั้ง LED แล้วค่อยเปลี่ยนเป็น true
const COUNT_SUPPLEMENT_IN_TOTAL = true;

// ใช้ยอด DLI สะสมที่บอร์ดบันทึกไว้ (คอลัมน์ dli_today) เป็นค่าหลัก
// เพราะบอร์ดใช้ค่านี้ตัดสินใจเปิดปิด LED ทำให้เว็บ ฐานข้อมูล และสถานะ LED ตรงกัน
// ตั้งเป็น false เพื่อกลับไปคำนวณบนเว็บเหมือนเดิม
const USE_BOARD_DLI = true;

// 1) คำนวณยอดรวม (ใช้ค่าจากบอร์ด และเลือกว่านับ Sensor 2 หรือไม่)
const originalProcess = processHistoryData;

function applyBoardDLI(rows) {
    let lastNatural = null;
    let lastSupplement = null;

    return rows.map(d => {
        const hasValue = d.dli_today !== null && d.dli_today !== undefined &&
                         Number.isFinite(Number(d.dli_today));
        if (hasValue) {
            if (d.light_role === "supplement") lastSupplement = Number(d.dli_today);
            else lastNatural = Number(d.dli_today);
        }
        return {
            ...d,
            dli_natural_calc: lastNatural ?? d.dli_natural_calc,
            dli_supplement_calc: lastSupplement ?? d.dli_supplement_calc
        };
    });
}

processHistoryData = function (rawData) {
    let rows = originalProcess(rawData);
    if (USE_BOARD_DLI) rows = applyBoardDLI(rows);

    return rows.map(d => {
        if (COUNT_SUPPLEMENT_IN_TOTAL) {
            return { ...d, dli_today_calc: d.dli_natural_calc + d.dli_supplement_calc };
        }
        return {
            ...d,
            lux_total: d.lux_natural,
            ppfd_total: d.ppfd_natural,
            dli_today_calc: d.dli_natural_calc
        };
    });
};

// 2) ป้ายแสดงวันที่ที่เลือก
const originalMetrics = updateDashboardMetrics;
updateDashboardMetrics = function (data) {
    originalMetrics(data);
    const day = selectedDate === getTodayThailand() ? "Today" : selectedDate;
    const label = document.getElementById("combDLI")?.previousElementSibling;
    if (label) label.textContent = `Total DLI (${day})`;

    if (!COUNT_SUPPLEMENT_IN_TOTAL) {
        const text = document.getElementById("s2ShareText");
        const bar = document.getElementById("s2ShareBar");
        if (text) text.textContent = "ไม่นับ (ยังไม่ติดตั้ง LED)";
        if (bar) bar.style.width = "0%";
    }
};

// 3) ตรวจผลการบันทึกจริง
async function patchRows(path, body) {
    const response = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
        method: "PATCH",
        headers: {
            "apikey": SUPABASE_KEY,
            "Authorization": `Bearer ${SUPABASE_KEY}`,
            "Content-Type": "application/json",
            "Prefer": "return=representation"
        },
        body: JSON.stringify(body)
    });
    if (!response.ok) throw new Error(`${path}: HTTP ${response.status} ${await response.text()}`);
    return response.json();
}

updateLampConfigInDatabase = async function () {
    if (!selectedGreenhouseID) return;
    try {
        const rows = await patchRows(`greenhouse?id=eq.${selectedGreenhouseID}`,
            { lamp_count: lampCount, lamp_watt: lampWatt });
        if (rows.length === 0) throw new Error("ไม่มีแถวถูกแก้ (ตรวจ RLS policy)");

        const gh = greenhouseList.find(g => Number(g.id) === Number(selectedGreenhouseID));
        if (gh) { gh.lamp_count = lampCount; gh.lamp_watt = lampWatt; }
        setStatus("อัปเดตข้อมูลหลอดไฟสำเร็จ");
    } catch (error) {
        console.error(error);
        setStatus("บันทึกข้อมูลหลอดไฟล้มเหลว", "error");
    }
};

updateDliTargetInDatabase = async function (newTarget) {
    if (!selectedGreenhouseID) return;
    const id = selectedGreenhouseID;
    const statusEl = document.getElementById("dliSaveStatus");
    if (statusEl) statusEl.textContent = "กำลังบันทึก...";

    try {
        const rows = await patchRows(`greenhouse?id=eq.${id}`, { dli_target: newTarget });
        if (rows.length === 0) throw new Error("ไม่มีแถวถูกแก้ (ตรวจ RLS policy)");

        await patchRows(`light_control?greenhouse_id=eq.${id}`, { target_dli: newTarget });
        await patchRows(`daily_light_summary?greenhouse_id=eq.${id}&summary_date=eq.${getTodayThailand()}`,
            { Target_DLI: newTarget });

        const gh = greenhouseList.find(g => Number(g.id) === Number(id));
        if (gh) gh.dli_target = newTarget;
        if (statusEl) statusEl.textContent = "บันทึกเรียบร้อย";
        setStatus("อัปเดต DLI Target สำเร็จ");
    } catch (error) {
        console.error(error);
        if (statusEl) statusEl.textContent = "บันทึกล้มเหลว";
        setStatus("บันทึก DLI Target ล้มเหลว", "error");
    }
};

// 4) ไม่เขียนทับ target เดิมของวันย้อนหลัง
const originalSave = saveDailySummaryToDB;
saveDailySummaryToDB = async function (greenhouseId, dateStr, stats) {
    let oldTarget = null;
    try {
        const response = await fetch(
            `${SUPABASE_URL}/rest/v1/daily_light_summary?select=Target_DLI&greenhouse_id=eq.${greenhouseId}&summary_date=eq.${dateStr}`,
            { headers: { "apikey": SUPABASE_KEY, "Authorization": `Bearer ${SUPABASE_KEY}` }, cache: "no-store" });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        oldTarget = (await response.json())[0]?.Target_DLI ?? null;
    } catch (error) {
        console.error("ข้ามการบันทึกสรุป:", error);
        return;
    }

    const current = dliTarget;
    if (oldTarget !== null) dliTarget = Number(oldTarget);
    const saving = originalSave(greenhouseId, dateStr, stats); // อ่าน dliTarget ทันทีตอนเรียก
    dliTarget = current;
    return saving;
};


// =====================================================
// 5) เมนูเลือกช่วงเวลากราฟ: ทั้งวัน / ±1 ชม. / ±3 ชม.
//    (±ชม. ใช้เฉพาะเมื่อดูข้อมูลของวันนี้)
// =====================================================
let chartWindow = "all";   // "all" | "1" | "3"

(function addChartWindowMenu() {
    const modeGroup = document.getElementById("displayModeSelect")?.closest(".form-group");
    if (!modeGroup || document.getElementById("chartWindowSelect")) return;

    const group = document.createElement("div");
    group.className = "form-group";
    group.innerHTML = `
        <label for="chartWindowSelect">ช่วงเวลากราฟ (เฉพาะวันนี้):</label>
        <select id="chartWindowSelect">
            <option value="all">ทั้งวัน</option>
            <option value="1">±1 ชั่วโมง จากเวลาปัจจุบัน</option>
            <option value="3">±3 ชั่วโมง จากเวลาปัจจุบัน</option>
        </select>`;
    modeGroup.after(group);

    group.querySelector("select").addEventListener("change", function () {
        chartWindow = this.value;
        const processed = processHistoryData(historyData);
        drawLightChart(processed);
        drawDLIChart(processed);
    });
})();

const HOUR_MS = 3600000;
const THAI_OFFSET_MS = 7 * HOUR_MS;

function getChartRange() {
    const base = getTimeScaleRange(selectedDate);
    if (chartWindow === "all" || selectedDate !== getTodayThailand()) {
        return { startMs: base.startMs, endMs: base.endMs, totalMs: base.totalMs, isWindow: false };
    }
    const span = Number(chartWindow) * HOUR_MS;
    const now = Date.now();
    return { startMs: now - span, endMs: now + span, totalMs: 2 * span, isWindow: true };
}

function thaiClock(ms) {
    return new Intl.DateTimeFormat("en-GB", {
        timeZone: TIME_ZONE, hour: "2-digit", minute: "2-digit", hour12: false
    }).format(new Date(ms));
}

function getChartTicks(range) {
    if (!range.isWindow) {
        const day = selectedDate || getTodayThailand();
        return ["05:00", "08:00", "11:00", "14:00", "17:00", "20:00", "23:00"].map(label => ({
            label, ms: new Date(`${day}T${label}:00+07:00`).getTime()
        }));
    }
    const step = chartWindow === "1" ? 30 * 60000 : HOUR_MS;
    const ticks = [];
    for (let ms = Math.ceil(range.startMs / step) * step; ms <= range.endMs; ms += step) {
        ticks.push({ label: thaiClock(ms), ms });
    }
    return ticks;
}

function getProfileMap() {
    const map = {};
    (targetProfileData || []).forEach(item => { map[Number(item.hour)] = Number(item.target_ppfd) || 0; });
    return map;
}

// ค่า Target PPFD สูงสุดของชั่วโมงที่อยู่ในช่วงที่แสดง
function getProfileMaxInRange(range) {
    const map = getProfileMap();
    let max = 0;
    let t = Math.floor((range.startMs + THAI_OFFSET_MS) / HOUR_MS) * HOUR_MS - THAI_OFFSET_MS;
    for (; t < range.endMs; t += HOUR_MS) {
        max = Math.max(max, map[new Date(t + THAI_OFFSET_MS).getUTCHours()] || 0);
    }
    return max;
}

function drawProfileSteps(ctx, range, xOf, yOf) {
    if (!targetProfileData || targetProfileData.length === 0) return;
    const map = getProfileMap();

    ctx.save();
    ctx.strokeStyle = "#ff5722";
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();

    let started = false, lastY = 0;
    let t = Math.floor((range.startMs + THAI_OFFSET_MS) / HOUR_MS) * HOUR_MS - THAI_OFFSET_MS;
    for (; t < range.endMs; t += HOUR_MS) {
        const hour = new Date(t + THAI_OFFSET_MS).getUTCHours();
        const x1 = xOf(Math.max(t, range.startMs));
        const x2 = xOf(Math.min(t + HOUR_MS, range.endMs));
        const y = yOf(map[hour] || 0);
        if (!started) {
            ctx.moveTo(x1, y);
            started = true;
        } else {
            ctx.lineTo(x1, lastY);
            ctx.lineTo(x1, y);
        }
        ctx.lineTo(x2, y);
        lastY = y;
    }
    ctx.stroke();
    ctx.restore();
}

function drawNowMarker(ctx, range, xOf, top, chartH) {
    const now = Date.now();
    if (selectedDate !== getTodayThailand() || now < range.startMs || now > range.endMs) return false;
    const x = xOf(now);
    ctx.save();
    ctx.strokeStyle = "#94a3b8";
    ctx.lineWidth = 1.5;
    ctx.setLineDash([2, 3]);
    ctx.beginPath();
    ctx.moveTo(x, top);
    ctx.lineTo(x, top + chartH);
    ctx.stroke();
    ctx.restore();
    return true;
}

function drawSeriesClipped(ctx, data, seriesList, range, xOf, yOf, box) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(box.left, box.top, box.chartW, box.chartH);
    ctx.clip();

    // ถ้า Combined เท่ากับ Sensor 1 (ไม่นับ Sensor 2) เส้นจะซ้อนกัน
    // จึงวาด Combined ก่อนด้วยเส้นหนาโปร่ง แล้ววาดเส้นอื่นทับ
    const isCombined = s => s.key === "ppfd_total" || s.key === "dli_today_calc";
    const overlapping = !COUNT_SUPPLEMENT_IN_TOTAL && seriesList.length > 1;
    const ordered = overlapping
        ? [...seriesList.filter(isCombined), ...seriesList.filter(s => !isCombined(s))]
        : seriesList;

    ordered.forEach(s => {
        const thick = overlapping && isCombined(s);
        ctx.save();
        ctx.strokeStyle = s.color;
        ctx.lineWidth = thick ? 7 : 2;
        ctx.globalAlpha = thick ? 0.4 : 1;
        ctx.beginPath();
        let started = false;
        data.forEach(d => {
            const t = new Date(d.timestamp).getTime();
            if (t < range.startMs - 600000 || t > range.endMs + 600000) return;
            const x = xOf(t);
            const y = yOf(Number(d[s.key]) || 0);
            if (!started) { ctx.moveTo(x, y); started = true; } else { ctx.lineTo(x, y); }
        });
        ctx.stroke();
        ctx.restore();
    });
    ctx.restore();
}

function drawAxes(ctx, box, range, yMin, yMax, decimals, withVerticalGrid) {
    const { left, right, top, chartW, chartH, width, height } = box;

    ctx.strokeStyle = "#e2e8f0";
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
        const y = top + (chartH * i / 4);
        const val = yMax - (yMax - yMin) * i / 4;
        ctx.beginPath();
        ctx.moveTo(left, y);
        ctx.lineTo(width - right, y);
        ctx.stroke();

        ctx.fillStyle = "#4a5568";
        ctx.font = "12px Segoe UI, Arial";
        ctx.textAlign = "right";
        ctx.fillText(val.toFixed(decimals), left - 8, y + 4);
    }

    ctx.fillStyle = "#4a5568";
    ctx.font = "12px Segoe UI, Arial";
    ctx.textAlign = "center";
    getChartTicks(range).forEach(tick => {
        const x = left + ((tick.ms - range.startMs) / range.totalMs) * chartW;
        ctx.fillText(tick.label, x, height - 10);
        if (withVerticalGrid) {
            ctx.save();
            ctx.strokeStyle = "#f1f5f9";
            ctx.beginPath();
            ctx.moveTo(x, top);
            ctx.lineTo(x, top + chartH);
            ctx.stroke();
            ctx.restore();
        }
    });
}

function chartBox(width, height) {
    const left = 60, right = 20, top = 35, bottom = 40;
    return { left, right, top, bottom, width, height, chartW: width - left - right, chartH: height - top - bottom };
}

function visibleData(data, range) {
    return (data || []).filter(d => {
        const t = new Date(d.timestamp).getTime();
        return t >= range.startMs - 600000 && t <= range.endMs + 600000;
    });
}

drawLightChart = function (data) {
    const canvas = document.getElementById("lightChart");
    const engine = prepareCanvas(canvas);
    if (!engine) return;
    const { ctx, width, height } = engine;
    const box = chartBox(width, height);
    const range = getChartRange();

    let seriesList = [];
    if (selectedDisplayMode === "combined") {
        seriesList.push({ name: "Combined PPFD", color: "#1976d2", key: "ppfd_total" });
    } else if (selectedDisplayMode === "natural") {
        seriesList.push({ name: "Sensor 1 (Natural)", color: "#f39c12", key: "ppfd_natural" });
    } else if (selectedDisplayMode === "supplement") {
        seriesList.push({ name: "Sensor 2 (Supplement)", color: "#9b59b6", key: "ppfd_supplement" });
    } else {
        seriesList.push({ name: "Sensor 1 (Natural)", color: "#f39c12", key: "ppfd_natural" });
        seriesList.push({ name: "Sensor 2 (Supplement)", color: "#9b59b6", key: "ppfd_supplement" });
        seriesList.push({ name: "Combined PPFD", color: "#1976d2", key: "ppfd_total" });
    }

    const visible = visibleData(data, range);
    let maxVal = 10;
    visible.forEach(d => seriesList.forEach(s => { maxVal = Math.max(maxVal, Number(d[s.key]) || 0); }));
    if (range.isWindow) {
        maxVal = Math.max(maxVal, getProfileMaxInRange(range)) * 1.1;
    }

    const xOf = ms => box.left + Math.max(0, Math.min(1, (ms - range.startMs) / range.totalMs)) * box.chartW;
    const yOf = v => box.top + box.chartH * (1 - Math.max(0, Math.min(1, v / maxVal)));

    drawAxes(ctx, box, range, 0, maxVal, 1, true);
    drawProfileSteps(ctx, range, xOf, yOf);
    drawSeriesClipped(ctx, visible, seriesList, range, xOf, yOf, box);
    const hasNow = drawNowMarker(ctx, range, xOf, box.top, box.chartH);

    const legendItems = [...seriesList];
    if (targetProfileData && targetProfileData.length > 0) {
        legendItems.push({ name: "Target Profile (PPFD)", color: "#ff5722", dashed: true });
    }
    if (hasNow && range.isWindow) legendItems.push({ name: "ตอนนี้", color: "#94a3b8", dashed: true });
    drawLegend(ctx, legendItems);
};

drawDLIChart = function (data) {
    const canvas = document.getElementById("dliChart");
    const engine = prepareCanvas(canvas);
    if (!engine) return;
    const { ctx, width, height } = engine;
    const box = chartBox(width, height);
    const range = getChartRange();

    let seriesList = [];
    if (selectedDisplayMode === "combined") {
        seriesList.push({ name: "Combined DLI", color: "#2e7d32", key: "dli_today_calc" });
    } else if (selectedDisplayMode === "natural") {
        seriesList.push({ name: "Sensor 1 DLI", color: "#e67e22", key: "dli_natural_calc" });
    } else if (selectedDisplayMode === "supplement") {
        seriesList.push({ name: "Sensor 2 DLI", color: "#8e44ad", key: "dli_supplement_calc" });
    } else {
        seriesList.push({ name: "Sensor 1 DLI", color: "#e67e22", key: "dli_natural_calc" });
        seriesList.push({ name: "Sensor 2 DLI", color: "#8e44ad", key: "dli_supplement_calc" });
        seriesList.push({ name: "Combined DLI", color: "#2e7d32", key: "dli_today_calc" });
    }

    const visible = visibleData(data, range);
    let yMin = 0;
    let yMax = dliTarget || 15;

    if (range.isWindow) {
        // ขยายสเกลให้เห็นการเปลี่ยนแปลงของช่วงนี้
        let lo = Infinity, hi = -Infinity;
        visible.forEach(d => seriesList.forEach(s => {
            const v = Number(d[s.key]) || 0;
            lo = Math.min(lo, v);
            hi = Math.max(hi, v);
        }));
        if (!Number.isFinite(lo)) { lo = 0; hi = dliTarget || 15; }
        const pad = Math.max((hi - lo) * 0.15, 0.01);
        yMin = Math.max(0, lo - pad);
        yMax = hi + pad;
    } else {
        visible.forEach(d => seriesList.forEach(s => { yMax = Math.max(yMax, Number(d[s.key]) || 0); }));
    }

    const spanY = yMax - yMin;
    const xOf = ms => box.left + Math.max(0, Math.min(1, (ms - range.startMs) / range.totalMs)) * box.chartW;
    const yOf = v => box.top + box.chartH * (1 - Math.max(0, Math.min(1, (v - yMin) / spanY)));

    drawAxes(ctx, box, range, yMin, yMax, spanY < 2 ? 3 : 1, false);

    // เส้น Target DLI (วาดเมื่อยังอยู่ในช่วงสเกลที่แสดง)
    if (dliTarget >= yMin && dliTarget <= yMax) {
        const targetY = yOf(dliTarget);
        ctx.save();
        ctx.strokeStyle = "#e11d48";
        ctx.lineWidth = 1.5;
        ctx.setLineDash([5, 5]);
        ctx.beginPath();
        ctx.moveTo(box.left, targetY);
        ctx.lineTo(width - box.right, targetY);
        ctx.stroke();
        ctx.restore();
    }

    drawSeriesClipped(ctx, visible, seriesList, range, xOf, yOf, box);
    const hasNow = drawNowMarker(ctx, range, xOf, box.top, box.chartH);

    const legendItems = [...seriesList, { name: `Target (${dliTarget} DLI)`, color: "#e11d48", dashed: true }];
    if (hasNow && range.isWindow) legendItems.push({ name: "ตอนนี้", color: "#94a3b8", dashed: true });
    drawLegend(ctx, legendItems);
};
