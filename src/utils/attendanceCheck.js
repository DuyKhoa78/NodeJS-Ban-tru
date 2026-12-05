const { Op } = require('sequelize');

function getNowVN() {
  const now = new Date();
  const todayVN = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(now);
  const timeParts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);
  const hh = timeParts.find(p => p.type === 'hour')?.value || '00';
  const mm = timeParts.find(p => p.type === 'minute')?.value || '00';
  return { todayVN, nowTime: `${hh === '24' ? '00' : hh}:${mm}` };
}

function getTodayVN() {
  return getNowVN().todayVN;
}

function addDaysYMD(ymd, deltaDays) {
  if (!ymd) return '';
  const [y, m, d] = String(ymd).slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return ymd;
  const dt = new Date(y, m - 1, d + deltaDays);
  return formatYMD(dt);
}

function normalizeHHMM(timeStr, fallback = '12:25') {
  if (!timeStr) return fallback;
  const match = String(timeStr).trim().match(/^(\d{1,2}):(\d{2})/);
  if (!match) return fallback;
  return `${match[1].padStart(2, '0')}:${match[2]}`;
}

/**
 * Xác định ngày tối đa được phép xuất báo cáo / tính số liệu:
 * - Mặc định chỉ đến TRƯỚC ngày hiện tại (hôm qua).
 * - Trừ khi ngày hiện tại (todayVN):
 *   (1) Không có bán trú (!hasBoardingToday), HOẶC
 *   (2) Đã kết thúc thời gian điểm danh (nowTime >= cutoffTime) VÀ tất cả các phòng đã chốt thủ công (isTodayFinalized).
 */
function evaluateReportDateWindow({
  todayVN,
  nowTime,
  cauHinh = null,
  hasBoardingToday = false,
  isTodayFinalized = false,
  loaiTruc = null,
}) {
  const yesterdayVN = addDaysYMD(todayVN, -1);
  const cutoffTime = loaiTruc === 0
    ? normalizeHHMM(cauHinh?.gio_ket_thuc_an, '11:55')
    : normalizeHHMM(cauHinh?.gio_ket_thuc_ngu || cauHinh?.gio_ket_thuc_an, '12:25');
  const normNowTime = normalizeHHMM(nowTime, '00:00');

  let canIncludeToday = false;
  let reason = 'before_attendance_end';
  let reasonLabel = '';

  if (!hasBoardingToday) {
    canIncludeToday = true;
    reason = 'no_boarding_today';
    reasonLabel = 'hôm nay không có bán trú';
  } else if (normNowTime >= cutoffTime && isTodayFinalized) {
    canIncludeToday = true;
    reason = 'today_finalized_after_end';
    reasonLabel = `đã qua giờ điểm danh (${cutoffTime}) và tất cả phòng đã chốt`;
  } else if (normNowTime < cutoffTime) {
    canIncludeToday = false;
    reason = 'before_attendance_end';
    reasonLabel = `hôm nay có bán trú và chưa hết giờ điểm danh (${cutoffTime})`;
  } else {
    canIncludeToday = false;
    reason = 'today_unfinalized';
    reasonLabel = 'hôm nay chưa chốt điểm danh đầy đủ';
  }

  return {
    todayVN,
    yesterdayVN,
    nowTime: normNowTime,
    cutoffTime,
    hasBoardingToday,
    isTodayFinalized,
    canIncludeToday,
    maxAllowedDate: canIncludeToday ? todayVN : yesterdayVN,
    reason,
    reasonLabel,
  };
}

async function getReportMaxAllowedDate(options = {}) {
  const { PhanCongTrucGV, DiemDanhPhong, CauHinhNgay, Phong, CauHinhHeThong } = require('../models');
  const { loaiTruc = null } = options || {};
  const { todayVN, nowTime } = getNowVN();

  const [cauHinh, activePhongs, phanCongsToday, cauhinhNgaysToday, diemDanhToday] = await Promise.all([
    CauHinhHeThong.findOne({ raw: true }),
    Phong.findAll({
      where: { dang_dung: true },
      attributes: ['ma_phong', 'loai_phong'],
      raw: true,
    }),
    PhanCongTrucGV.findAll({
      where: {
        ngay: todayVN,
        loai_truc: 0,
        xac_nhan_truc: { [Op.ne]: false },
      },
      attributes: ['ngay', 'loai_truc', 'ma_phong_id', 'nhiem_vu'],
      raw: true,
    }),
    CauHinhNgay.findAll({
      where: { ngay: todayVN },
      raw: true,
    }),
    DiemDanhPhong.findAll({
      where: { ngay: todayVN, loai_truc: 0 },
      raw: true,
    }),
  ]);

  const requiredToday = buildRequiredShiftRooms(activePhongs, phanCongsToday, cauhinhNgaysToday);
  const hasBoardingToday = requiredToday.size > 0;

  let isTodayFinalized = true;
  if (hasBoardingToday) {
    const ddpMap = new Map();
    diemDanhToday.forEach(d => {
      ddpMap.set(`${d.ngay}_${d.loai_truc}_${d.ma_phong_id}`, d);
    });
    for (const [key] of requiredToday.entries()) {
      const evalRes = evaluateRoomChotStatus(ddpMap.get(key));
      if (!evalRes.isFinalized) {
        isTodayFinalized = false;
        break;
      }
    }
  }

  return evaluateReportDateWindow({
    todayVN,
    nowTime,
    cauHinh,
    hasBoardingToday,
    isTodayFinalized,
    loaiTruc,
  });
}

function getLastDayOfMonth(year, month) {
  const y = parseInt(year, 10);
  const m = parseInt(month, 10);
  const lastDay = new Date(y, m, 0).getDate();
  return `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
}

function formatYMD(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatDMY(ymd) {
  if (!ymd) return '';
  const parts = String(ymd).slice(0, 10).split('-');
  return parts.length === 3 ? `${parts[2]}/${parts[1]}/${parts[0]}` : ymd;
}

/**
 * Tính khoảng ngày của tháng kèm các ngày liên quan thuộc tuần đầu / tuần cuối giao thoa của tháng đó.
 * Ví dụ: Tháng 10/2026 (01/10 là Thứ 5) -> tuần đầu tháng bắt đầu từ Thứ 2 ngày 28/09/2026.
 * Tháng 09/2026 (30/09 là Thứ 4) -> tuần cuối tháng kết thúc vào Thứ 6 ngày 02/10/2026.
 */
function getRelatedMonthBounds(year, month) {
  const y = parseInt(year, 10);
  const m = parseInt(month, 10);
  const firstDate = new Date(y, m - 1, 1);
  const lastDayNum = new Date(y, m, 0).getDate();
  const lastDate = new Date(y, m - 1, lastDayNum);

  let startBound = new Date(firstDate);
  const firstDow = firstDate.getDay(); // 0=CN, 1=T2..5=T6, 6=T7
  if (firstDow >= 2 && firstDow <= 5) {
    startBound.setDate(startBound.getDate() - (firstDow - 1));
  }

  let endBound = new Date(lastDate);
  const lastDow = lastDate.getDay();
  if (lastDow >= 1 && lastDow <= 4) {
    endBound.setDate(endBound.getDate() + (5 - lastDow));
  }

  return {
    monthStart: `${y}-${String(m).padStart(2, '0')}-01`,
    monthEnd: `${y}-${String(m).padStart(2, '0')}-${String(lastDayNum).padStart(2, '0')}`,
    relatedStart: formatYMD(startBound),
    relatedEnd: formatYMD(endBound),
  };
}

/**
 * Kiểm tra một bản ghi DiemDanhPhong có được chốt thủ công hợp lệ hay không.
 * Quy định: Hệ thống tự động chốt (ma_gv_chot_id == null hoặc ghi_chu_chot chứa 'Hệ thống')
 * được tính là CHƯA CHỐT.
 */
function evaluateRoomChotStatus(ps) {
  if (!ps) {
    return { isFinalized: false, statusType: 'chua_chot', statusLabel: 'Chưa chốt' };
  }
  const isCompleted =
    ps.trang_thai_chot === 'da_chot' ||
    (Boolean(ps.da_diem_danh) && ps.trang_thai_chot !== 'dang_chot' && ps.trang_thai_chot !== 'mo_chot');
  if (!isCompleted) {
    if (ps.trang_thai_chot === 'dang_chot') {
      return { isFinalized: false, statusType: 'dang_chot', statusLabel: 'Chưa chốt đủ (mới chốt một phần)' };
    }
    return { isFinalized: false, statusType: 'chua_chot', statusLabel: 'Chưa chốt' };
  }
  const note = String(ps.ghi_chu_chot || '');
  const isAuto = ps.ma_gv_chot_id === null || ps.ma_gv_chot_id === undefined || note.includes('Hệ thống');
  if (isAuto) {
    return { isFinalized: false, statusType: 'he_thong_chot', statusLabel: 'Hệ thống tự chốt (tính là chưa chốt)' };
  }
  return { isFinalized: true, statusType: 'da_chot', statusLabel: 'Đã chốt' };
}

/**
 * Xác định khoảng ngày thực sự cần kiểm tra chốt điểm danh.
 * Nguyên tắc:
 * - Luôn kiểm tra CHÍNH XÁC trong phạm vi [start, end] được yêu cầu.
 * - KHÔNG tự ý mở rộng sang tháng trước / tháng sau (tránh trường hợp xem báo cáo
 *   01/11–30/11 hoặc 01/10–30/11 nhưng bị chặn bởi các ngày tháng 12 chưa diễn ra).
 * - Chỉ dùng biên tháng chuẩn [YYYY-MM-01, ngày cuối tháng] làm mặc định khi thiếu start hoặc end.
 */
function resolveEffectiveCheckRange(start, end, options = {}) {
  const { targetMonth = null } = options || {};
  let effectiveStart = start ? String(start).slice(0, 10) : null;
  let effectiveEnd = end ? String(end).slice(0, 10) : null;

  if ((!effectiveStart || !effectiveEnd) && targetMonth && targetMonth.year && targetMonth.month) {
    const y = parseInt(targetMonth.year, 10);
    const m = parseInt(targetMonth.month, 10);
    if (y && m) {
      if (!effectiveStart) effectiveStart = `${y}-${String(m).padStart(2, '0')}-01`;
      if (!effectiveEnd) effectiveEnd = getLastDayOfMonth(y, m);
    }
  }

  if (effectiveStart && !effectiveEnd) effectiveEnd = effectiveStart;
  if (!effectiveStart && effectiveEnd) effectiveStart = effectiveEnd;

  return { effectiveStart, effectiveEnd };
}

/**
 * Lọc danh sách các lượt (ngày, ca trực, phòng) bắt buộc phải chốt điểm danh thủ công.
 * Quy định nghiệp vụ: Ca Ngủ (loai_truc = 1) không bắt buộc chốt để không chặn chốt kỳ / báo cáo
 * (trừ khi truyền { includeSleep: true }).
 */
function buildRequiredShiftRooms(activePhongs, phanCongs, cauhinhNgays, options = {}) {
  const { specificDates = null, includeSleep = false } = options || {};
  const activePhongSet = new Set(activePhongs.map(p => p.ma_phong));
  const nghiSet = new Set(cauhinhNgays.filter(c => c.is_nghi).map(c => c.ngay));
  const specificSet = Array.isArray(specificDates) && specificDates.length > 0 ? new Set(specificDates) : null;

  const requiredShiftRooms = new Map();
  phanCongs.forEach(pc => {
    if (!includeSleep && Number(pc.loai_truc) === 1) return;
    if (!activePhongSet.has(pc.ma_phong_id)) return;
    if (nghiSet.has(pc.ngay)) return;
    if (specificSet && !specificSet.has(pc.ngay)) return;
    if (Number(pc.loai_truc) === 0 && Number(pc.nhiem_vu) !== 0) return;
    const key = `${pc.ngay}_${pc.loai_truc}_${pc.ma_phong_id}`;
    if (!requiredShiftRooms.has(key)) {
      requiredShiftRooms.set(key, {
        ngay: pc.ngay,
        loai_truc: pc.loai_truc,
        ma_phong_id: pc.ma_phong_id,
      });
    }
  });
  return requiredShiftRooms;
}

/**
 * Kiểm tra tất cả các phòng đang hoạt động có lịch trực trong khoảng ngày [start, end]
 * đã được chốt điểm danh thủ công hay chưa.
 *
 * @param {string} start - YYYY-MM-DD
 * @param {string} end - YYYY-MM-DD
 * @param {object} options
 * @param {number|null} options.loaiTruc - 0 (chỉ Ca Ăn), 1 (chỉ Ca Ngủ), null (mặc định kiểm tra Ca Ăn; kèm Ca Ngủ nếu includeSleep=true)
 * @param {{year: number, month: number}|null} options.targetMonth - Tháng mặc định nếu thiếu start/end
 * @param {string[]|null} options.specificDates - Nếu chỉ kiểm tra các ngày cụ thể trong [start, end]
 * @param {boolean} options.includeSleep - Có bắt buộc kiểm tra Ca Ngủ hay không (mặc định false - bỏ qua Ca Ngủ)
 */
async function checkAttendanceFinalizedForRange(start, end, options = {}) {
  const { PhanCongTrucGV, DiemDanhPhong, CauHinhNgay, Phong } = require('../models');
  const {
    loaiTruc = null,
    targetMonth = null,
    specificDates = null,
    includeSleep = false,
    allowFuture = false,
  } = options;

  const { effectiveStart, effectiveEnd } = resolveEffectiveCheckRange(start, end, { targetMonth });

  let windowInfo = null;
  if (!allowFuture) {
    windowInfo = await getReportMaxAllowedDate({ loaiTruc });
    if (effectiveEnd > windowInfo.todayVN || effectiveStart > windowInfo.todayVN) {
      return {
        ok: false,
        effectiveStart,
        effectiveEnd,
        max_allowed_date: windowInfo.maxAllowedDate,
        today: windowInfo.todayVN,
        unfinalized_count: 0,
        unfinalized_days_count: 0,
        unfinalized: [],
        summary_by_date: [],
        error_message:
          `Không thể xuất báo cáo hoặc chốt sổ cho khoảng ngày tương lai (${formatDMY(effectiveStart)} → ${formatDMY(effectiveEnd)}). ` +
          `Báo cáo chỉ được phép tính tối đa đến hết ngày ${formatDMY(windowInfo.maxAllowedDate)} (${windowInfo.reasonLabel})!`,
      };
    }

    if (effectiveEnd === windowInfo.todayVN && !windowInfo.canIncludeToday && windowInfo.reason === 'before_attendance_end') {
      return {
        ok: false,
        effectiveStart,
        effectiveEnd,
        max_allowed_date: windowInfo.maxAllowedDate,
        today: windowInfo.todayVN,
        unfinalized_count: 0,
        unfinalized_days_count: 0,
        unfinalized: [],
        summary_by_date: [],
        error_message:
          `Hôm nay (${formatDMY(windowInfo.todayVN)}) đang có bán trú và chưa kết thúc thời gian điểm danh (sau ${windowInfo.cutoffTime}). ` +
          `Hiện chỉ được phép xuất báo cáo đến trước ngày hiện tại (tối đa ${formatDMY(windowInfo.yesterdayVN)})!`,
      };
    }
  }

  const queryLoaiTruc = !includeSleep
    ? (loaiTruc === 0 || loaiTruc === 1 ? 0 : 0)
    : (loaiTruc === 0 || loaiTruc === 1 ? loaiTruc : null);

  const pcWhere = {
    ngay: { [Op.between]: [effectiveStart, effectiveEnd] },
    xac_nhan_truc: { [Op.ne]: false },
  };
  if (queryLoaiTruc === 0 || queryLoaiTruc === 1) {
    pcWhere.loai_truc = queryLoaiTruc;
  }

  const [activePhongs, phanCongs, cauhinhNgays, diemDanhPhongs] = await Promise.all([
    Phong.findAll({
      where: { dang_dung: true },
      attributes: ['ma_phong', 'loai_phong'],
      raw: true,
    }),
    PhanCongTrucGV.findAll({
      where: pcWhere,
      attributes: ['ngay', 'loai_truc', 'ma_phong_id', 'nhiem_vu'],
      order: [['ngay', 'ASC'], ['loai_truc', 'ASC'], ['ma_phong_id', 'ASC']],
      raw: true,
    }),
    CauHinhNgay.findAll({
      where: { ngay: { [Op.between]: [effectiveStart, effectiveEnd] } },
      raw: true,
    }),
    DiemDanhPhong.findAll({
      where: {
        ngay: { [Op.between]: [effectiveStart, effectiveEnd] },
        ...(queryLoaiTruc === 0 || queryLoaiTruc === 1 ? { loai_truc: queryLoaiTruc } : {}),
      },
      raw: true,
    }),
  ]);

  // Map trạng thái chốt theo key `${ngay}_${loai_truc}_${ma_phong_id}`
  const ddpMap = new Map();
  diemDanhPhongs.forEach(d => {
    ddpMap.set(`${d.ngay}_${d.loai_truc}_${d.ma_phong_id}`, d);
  });

  // Tập hợp các cặp (ngay, loai_truc, ma_phong_id) cần phải chốt điểm danh
  const requiredShiftRooms = buildRequiredShiftRooms(activePhongs, phanCongs, cauhinhNgays, {
    specificDates,
    includeSleep,
  });

  const unfinalized = [];
  const byDateMap = new Map();

  for (const [key, item] of requiredShiftRooms.entries()) {
    const ps = ddpMap.get(key);
    const evalRes = evaluateRoomChotStatus(ps);
    if (!evalRes.isFinalized) {
      const entry = {
        ngay: item.ngay,
        ngay_dmy: formatDMY(item.ngay),
        loai_truc: item.loai_truc,
        loai_label: item.loai_truc === 0 ? 'Ca Ăn' : 'Ca Ngủ',
        ma_phong_id: item.ma_phong_id,
        status_type: evalRes.statusType,
        status_label: evalRes.statusLabel,
      };
      unfinalized.push(entry);

      if (!byDateMap.has(item.ngay)) {
        byDateMap.set(item.ngay, {
          ngay: item.ngay,
          ngay_dmy: formatDMY(item.ngay),
          an_rooms: [],
          ngu_rooms: [],
        });
      }
      const dGroup = byDateMap.get(item.ngay);
      const roomTag =
        evalRes.statusType === 'he_thong_chot'
          ? `${item.ma_phong_id} (HT tự chốt)`
          : evalRes.statusType === 'dang_chot'
            ? `${item.ma_phong_id} (Chốt dở)`
            : `${item.ma_phong_id} (Chưa chốt)`;
      if (item.loai_truc === 0) dGroup.an_rooms.push(roomTag);
      else dGroup.ngu_rooms.push(roomTag);
    }
  }

  const summaryByDate = Array.from(byDateMap.values());
  if (unfinalized.length === 0) {
    return {
      ok: true,
      effectiveStart,
      effectiveEnd,
      max_allowed_date: windowInfo?.maxAllowedDate || null,
      today: windowInfo?.todayVN || null,
      unfinalized_count: 0,
      unfinalized_days_count: 0,
      unfinalized: [],
      summary_by_date: [],
      error_message: null,
    };
  }

  const dateDescriptions = summaryByDate.slice(0, 6).map(d => {
    const parts = [];
    if (d.an_rooms.length > 0) parts.push(`Ca Ăn: ${d.an_rooms.join(', ')}`);
    if (d.ngu_rooms.length > 0) parts.push(`Ca Ngủ: ${d.ngu_rooms.join(', ')}`);
    return `• Ngày ${d.ngay_dmy}: ${parts.join(' | ')}`;
  });
  const moreCount = summaryByDate.length - 6;
  const moreText = moreCount > 0 ? `\n... và ${moreCount} ngày khác chưa chốt hoàn tất.` : '';
  const maxDateHint = windowInfo?.maxAllowedDate && effectiveEnd > windowInfo.maxAllowedDate
    ? `\n(Hiện tại chỉ có thể xuất báo cáo tối đa đến hết ngày ${formatDMY(windowInfo.maxAllowedDate)}.)`
    : '';

  const errorMessage =
    `Chưa chốt điểm danh đầy đủ! Còn ${unfinalized.length} lượt phòng trong ${summaryByDate.length} ngày thuộc kỳ/tháng này chưa chốt chính thức (Lưu ý: Hệ thống tự động chốt vẫn tính là CHƯA CHỐT):\n` +
    dateDescriptions.join('\n') +
    moreText +
    `\nVui lòng vào Điểm danh hoặc Giám sát chốt để chốt điểm danh tất cả các ngày liên quan trước khi thực hiện!${maxDateHint}`;

  return {
    ok: false,
    effectiveStart,
    effectiveEnd,
    max_allowed_date: windowInfo?.maxAllowedDate || null,
    today: windowInfo?.todayVN || null,
    unfinalized_count: unfinalized.length,
    unfinalized_days_count: summaryByDate.length,
    unfinalized,
    summary_by_date: summaryByDate,
    error_message: errorMessage,
  };
}

module.exports = {
  getNowVN,
  getTodayVN,
  addDaysYMD,
  evaluateReportDateWindow,
  getReportMaxAllowedDate,
  getRelatedMonthBounds,
  resolveEffectiveCheckRange,
  evaluateRoomChotStatus,
  buildRequiredShiftRooms,
  checkAttendanceFinalizedForRange,
};
