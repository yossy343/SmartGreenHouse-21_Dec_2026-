// app-fix.js : load AFTER app.js. Remove the <script> line to undo.

// ติดตั้ง LED แล้วค่อยเปลี่ยนเป็น true
const COUNT_SUPPLEMENT_IN_TOTAL = false;

// 1) ไม่นับ Sensor 2 ในยอดรวม
const originalProcess = processHistoryData;
processHistoryData = function (rawData) {
    const rows = originalProcess(rawData);
    if (COUNT_SUPPLEMENT_IN_TOTAL) return rows;
    return rows.map(d => ({
        ...d,
        lux_total: d.lux_natural,
        ppfd_total: d.ppfd_natural,
        dli_today_calc: d.dli_natural_calc
    }));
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
