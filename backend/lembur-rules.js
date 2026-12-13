/**
 * Aturan Perhitungan Lembur BP NET
 * - Hari kerja (Senin-Jumat, termasuk cuti bersama yang bukan tanggal merah):
 *   - Senin-Kamis: jam kerja 08:00 - 17:00, lembur mulai 17:00 s/d check out aktual (min 1 jam -> >= 18:00)
 *   - Jumat: jam kerja 08:00 - 17:30, lembur mulai 17:30 s/d check out aktual (min 1 jam -> >= 18:30)
 *   - Jika check out 00:00, kosong, atau auto-close (C/Out status kosong pada 17:00/17:30) -> dianggap tidak lembur
 * - Hari libur (Sabtu, Minggu, dan tanggal merah nasional NON cuti bersama):
 *   - Lembur dimulai dari check in s/d check out aktual (min 1 jam)
 *   - Jika auto-close (C/Out status kosong pada 17:00/17:30), tetap dihitung lembur sampai jam auto-close tersebut
 *   - Potong istirahat 01:00 bila rentang melewati 12:00 - 13:00 (mengikuti form_lembur.php)
 */

const DAY_NAMES_ID = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];

export function timeToMinutes(hhmm) {
  if (!hhmm || typeof hhmm !== 'string') return null;
  const m = hhmm.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

export function minutesToTime(totalMinutes) {
  if (!Number.isFinite(totalMinutes)) return '';
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(totalMinutes)));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function getDayInfo(workDateIso, holidayMap = new Map()) {
  const m = String(workDateIso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) {
    return { dow: -1, dayName: '', isWeekend: false, isNationalHoliday: false, holidayName: '', isHoliday: false };
  }
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  const dow = d.getUTCDay();
  const dayName = DAY_NAMES_ID[dow] || '';
  const isWeekend = dow === 0 || dow === 6;
  const holidayName = holidayMap.get(workDateIso) || '';
  const isNationalHoliday = Boolean(holidayName);
  return {
    dow,
    dayName,
    isWeekend,
    isNationalHoliday,
    holidayName,
    isHoliday: isWeekend || isNationalHoliday,
  };
}

export function computeOvertimeMetrics({ workDate, startTime, endTime, holidayMap = new Map() }) {
  const dayInfo = getDayInfo(workDate, holidayMap);
  const startMin = timeToMinutes(startTime);
  const endMin = timeToMinutes(endTime);
  const keterangan = dayInfo.isHoliday ? 'Hari Libur' : 'Hari Kerja';

  if (startMin === null || endMin === null || endMin <= startMin) {
    return {
      ...dayInfo,
      keterangan,
      duration_minutes: 0,
      istirahat_minutes: 0,
      net_lembur_hours: 0,
      estimated_faktor: 0,
    };
  }

  const durationMinutes = endMin - startMin;
  let istirahatMinutes = 0;
  // Aturan form_lembur.php: Hari Libur dengan start <= 12:00 dan end > 13:00 potong istirahat 1 jam
  if (keterangan === 'Hari Libur' && startMin <= 12 * 60 && endMin > 13 * 60) {
    istirahatMinutes = 60;
  }

  const netHours = Math.max(0, (durationMinutes - istirahatMinutes) / 60);
  let faktor = 0;
  if (keterangan === 'Hari Kerja') {
    const v1 = netHours >= 0.9 ? 1 : 0;
    const v2 = Math.max(0, netHours - v1);
    faktor = v1 * 1.5 + v2 * 2;
  } else {
    const v2 = Math.min(7, netHours);
    const v3 = netHours >= 8 ? 1 : Math.max(0, netHours - v2);
    const v4 = Math.max(0, netHours - (v2 + v3));
    faktor = v2 * 2 + v3 * 3 + v4 * 4;
  }

  return {
    ...dayInfo,
    keterangan,
    duration_minutes: durationMinutes,
    istirahat_minutes: istirahatMinutes,
    net_lembur_hours: Number(netHours.toFixed(2)),
    estimated_faktor: Number(faktor.toFixed(2)),
  };
}

/**
 * Evaluasi 1 record absensi BP NET menjadi kandidat lembur sesuai aturan perusahaan.
 */
export function evaluateAttendanceOvertime(record, holidayMap = new Map()) {
  const workDate = record.work_date;
  const dayInfo = getDayInfo(workDate, holidayMap);
  const clockIn = String(record.clock_in || '').trim();
  const clockOut = String(record.clock_out || '').trim();
  const clockOutStatus = String(record.clock_out_status || '').trim();

  const base = {
    work_date: workDate,
    day_name: dayInfo.dayName,
    is_weekend: dayInfo.isWeekend,
    is_national_holiday: dayInfo.isNationalHoliday,
    holiday_name: dayInfo.holidayName,
    keterangan: dayInfo.isHoliday ? 'Hari Libur' : 'Hari Kerja',
    clock_in: clockIn,
    clock_out: clockOut,
    clock_in_status: record.clock_in_status || '',
    clock_out_status: clockOutStatus,
    duration_raw: record.duration || '',
    start_time: '',
    min_start_time: '',
    end_time: '',
    duration_minutes: 0,
    istirahat_minutes: 0,
    net_lembur_hours: 0,
    estimated_faktor: 0,
    eligible: false,
    is_forgotten_checkout: false,
    is_auto_close_early: false,
    reason: '',
  };

  if (!clockOut || clockOut === '00:00') {
    return {
      ...base,
      is_forgotten_checkout: true,
      reason: 'Check out 00:00 / tidak tercatat (dianggap tidak lembur)',
    };
  }

  // Bitrix Timeman otomatis mengisi 17:00/17:30 dengan status C/Out kosong bila lupa check-out.
  // Pada hari kerja dianggap tidak lembur; pada hari libur/Sabtu/Minggu tetap dihitung s/d jam auto-close.
  // Pengecualian hari kerja: bila masuk lebih dari 1 jam sebelum 08:00, kompensasi masuk pagi
  // tetap bisa diajukan (jam mulai boleh diturunkan sebesar selisihnya, selesai di jam auto-close).
  const isAutoClose = !clockOutStatus && (clockOut === '17:00' || clockOut === '17:30');
  if (isAutoClose && !dayInfo.isHoliday) {
    const standardStart = dayInfo.dow === 5 ? '17:30' : '17:00';
    const clockInMin = timeToMinutes(clockIn);
    const earlyDiffMin = (clockIn && clockIn !== '00:00' && clockInMin !== null) ? (8 * 60 - clockInMin) : 0;
    if (earlyDiffMin > 60) {
      const minStartTime = minutesToTime(Math.max(0, timeToMinutes(standardStart) - earlyDiffMin));
      return {
        ...base,
        is_forgotten_checkout: true,
        is_auto_close_early: true,
        start_time: standardStart,
        min_start_time: minStartTime,
        end_time: clockOut,
        eligible: true,
        reason: `Pulang tidak tercatat (auto-close ${clockOut}). Kompensasi masuk pagi ${clockIn}: turunkan Jam Mulai sampai ${minStartTime}.`,
      };
    }
    return {
      ...base,
      is_forgotten_checkout: true,
      reason: `Auto-close ${clockOut} tanpa status Check Out (tidak lembur)`,
    };
  }

  let startTime = '';
  let minStartTime = '';
  if (dayInfo.isHoliday) {
    if (!clockIn || clockIn === '00:00') {
      return { ...base, reason: 'Check in tidak tercatat' };
    }
    startTime = clockIn;
    minStartTime = clockIn;
  } else {
    startTime = dayInfo.dow === 5 ? '17:30' : '17:00';
    const defaultStartMin = timeToMinutes(startTime);
    const clockInMin = timeToMinutes(clockIn);
    // Jika masuk > 1 jam lebih awal dari 08:00, beri batas geser manual (17:00 - selisih pagi)
    if (clockIn && clockIn !== '00:00' && clockInMin !== null && (8 * 60 - clockInMin) > 60) {
      const earlyDiffMin = 8 * 60 - clockInMin;
      minStartTime = minutesToTime(Math.max(0, defaultStartMin - earlyDiffMin));
    } else {
      minStartTime = startTime;
    }
  }

  const metrics = computeOvertimeMetrics({
    workDate,
    startTime,
    endTime: clockOut,
    holidayMap,
  });

  const endMin = timeToMinutes(clockOut);
  const minStartMin = timeToMinutes(minStartTime);
  const rawPossibleMinutes = (endMin !== null && minStartMin !== null) ? (endMin - minStartMin) : 0;
  const maxPossibleIstirahat = (dayInfo.isHoliday && minStartMin !== null && endMin !== null && minStartMin <= 12 * 60 && endMin > 13 * 60) ? 60 : 0;
  const maxPossibleNetMinutes = Math.max(0, rawPossibleMinutes - maxPossibleIstirahat);
  const netMinutes = Math.max(0, metrics.duration_minutes - metrics.istirahat_minutes);

  if (netMinutes < 60 && maxPossibleNetMinutes < 60) {
    return {
      ...base,
      ...metrics,
      start_time: startTime,
      min_start_time: minStartTime,
      end_time: clockOut,
      eligible: false,
      reason: rawPossibleMinutes <= 0
        ? `Pulang sebelum batas lembur (${minStartTime})`
        : `Durasi bersih ${maxPossibleNetMinutes} menit (kurang dari minimal 1 jam)`,
    };
  }

  return {
    ...base,
    ...metrics,
    start_time: startTime,
    min_start_time: minStartTime,
    end_time: clockOut,
    eligible: true,
    reason: dayInfo.isHoliday
      ? `${dayInfo.holidayName || dayInfo.dayName} (Check In - ${isAutoClose ? `Auto-close ${clockOut}` : 'Check Out'})`
      : `Lembur setelah ${startTime} (${metrics.duration_minutes} menit)`,
  };
}

export function formatPeriodeFromIso(workDateIso) {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const m = String(workDateIso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return '';
  const monthIdx = Number(m[2]) - 1;
  const yy = m[1].slice(-2);
  return `${months[monthIdx] || 'Jan'}-${yy}`;
}
