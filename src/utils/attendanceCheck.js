const { Op } = require('sequelize');
const { PhanCongTrucGV, DiemDanhPhong, CauHinhNgay, Phong } = require('../models');

function getTodayVN() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date());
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
 * Kiểm tra tất cả các phòng đang hoạt động có lịch trực trong khoảng ngày [start, end]
 * (và các ngày liên quan trong tháng đó) đã được chốt điểm danh thủ công hay chưa.
 *
 * @param {string} start - YYYY-MM-DD
 * @param {string} end - YYYY-MM-DD
 * @param {object} options
 * @param {number|null} options.loaiTruc - 0 (chỉ Ca Ăn), 1 (chỉ Ca Ngủ), null (cả 2 ca)
 * @param {boolean} options.expandRelatedMonth - Mở rộng kiểm tra toàn bộ các ngày liên quan của tháng
 * @param {{year: number, month: number}|null} options.targetMonth - Tháng mục tiêu (nếu có)
 * @param {string[]|null} options.specificDates - Nếu chỉ kiểm tra các ngày cụ thể (khi expandRelatedMonth = false)
 */
async function checkAttendanceFinalizedForRange(start, end, options = {}) {
  const {
    loaiTruc = null,
    expandRelatedMonth = true,
    targetMonth = null,
    specificDates = null,
  } = options;

  let effectiveStart = start;
  let effectiveEnd = end;

  if (targetMonth && targetMonth.year && targetMonth.month) {
    const bounds = getRelatedMonthBounds(targetMonth.year, targetMonth.month);
    if (!effectiveStart || bounds.relatedStart < effectiveStart) effectiveStart = bounds.relatedStart;
    if (!effectiveEnd || bounds.relatedEnd > effectiveEnd) effectiveEnd = bounds.relatedEnd;
  } else if (expandRelatedMonth && start && end) {
    const [y1, m1] = start.split('-').map(Number);
    const [y2, m2] = end.split('-').map(Number);
    if (y1 && m1 && y2 && m2) {
      if (y1 === y2 && m1 === m2) {
        const bounds = getRelatedMonthBounds(y1, m1);
        if (bounds.relatedStart < effectiveStart) effectiveStart = bounds.relatedStart;
        // Nếu end là cuối tháng (hoặc gần cuối tháng >= 25), mở rộng hết các ngày liên quan cuối tháng
        if (end >= bounds.monthEnd || parseInt(end.slice(8, 10), 10) >= 25) {
          if (bounds.relatedEnd > effectiveEnd) effectiveEnd = bounds.relatedEnd;
        }
      } else {
        // Khoảng ngày giao thoa 2 tháng (VD: Đợt 1 từ 07/09 -> 02/10 hoặc Suất ăn 30/09 -> 29/10)
        // Tìm tháng chính (tháng chứa phần lớn số ngày hoặc tháng của điểm giữa)
        const midTime = (new Date(start + 'T00:00:00').getTime() + new Date(end + 'T00:00:00').getTime()) / 2;
        const midDate = new Date(midTime);
        const mainBounds = getRelatedMonthBounds(midDate.getFullYear(), midDate.getMonth() + 1);
        if (mainBounds.relatedStart < effectiveStart) effectiveStart = mainBounds.relatedStart;
        if (end >= mainBounds.monthEnd || parseInt(end.slice(8, 10), 10) >= 25) {
          if (mainBounds.relatedEnd > effectiveEnd) effectiveEnd = mainBounds.relatedEnd;
        }
      }
    }
  }

  const pcWhere = {
    ngay: { [Op.between]: [effectiveStart, effectiveEnd] },
    xac_nhan_truc: { [Op.ne]: false },
  };
  if (loaiTruc === 0 || loaiTruc === 1) {
    pcWhere.loai_truc = loaiTruc;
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
        ...(loaiTruc === 0 || loaiTruc === 1 ? { loai_truc: loaiTruc } : {}),
      },
      raw: true,
    }),
  ]);

  const activePhongSet = new Set(activePhongs.map(p => p.ma_phong));
  const nghiSet = new Set(cauhinhNgays.filter(c => c.is_nghi).map(c => c.ngay));
  const specificSet = Array.isArray(specificDates) && specificDates.length > 0 ? new Set(specificDates) : null;

  // Map trạng thái chốt theo key `${ngay}_${loai_truc}_${ma_phong_id}`
  const ddpMap = new Map();
  diemDanhPhongs.forEach(d => {
    ddpMap.set(`${d.ngay}_${d.loai_truc}_${d.ma_phong_id}`, d);
  });

  // Tập hợp các cặp (ngay, loai_truc, ma_phong_id) cần phải chốt điểm danh
  // Lưu ý:
  // - Chỉ tính phòng đang hoạt động (dang_dung = true)
  // - Ca ăn (loai_truc = 0) chỉ tính các phòng có phân công Điểm danh (nhiem_vu = 0)
  const requiredShiftRooms = new Map();
  phanCongs.forEach(pc => {
    if (!activePhongSet.has(pc.ma_phong_id)) return;
    if (nghiSet.has(pc.ngay)) return;
    if (specificSet && !specificSet.has(pc.ngay) && !expandRelatedMonth) return;
    if (pc.loai_truc === 0 && Number(pc.nhiem_vu) !== 0) return;
    const key = `${pc.ngay}_${pc.loai_truc}_${pc.ma_phong_id}`;
    if (!requiredShiftRooms.has(key)) {
      requiredShiftRooms.set(key, {
        ngay: pc.ngay,
        loai_truc: pc.loai_truc,
        ma_phong_id: pc.ma_phong_id,
      });
    }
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

  const errorMessage =
    `Chưa chốt điểm danh đầy đủ! Còn ${unfinalized.length} lượt phòng trong ${summaryByDate.length} ngày thuộc kỳ/tháng này chưa chốt chính thức (Lưu ý: Hệ thống tự động chốt vẫn tính là CHƯA CHỐT):\n` +
    dateDescriptions.join('\n') +
    moreText +
    `\nVui lòng vào Điểm danh hoặc Giám sát chốt để chốt điểm danh tất cả các ngày liên quan trước khi thực hiện!`;

  return {
    ok: false,
    effectiveStart,
    effectiveEnd,
    unfinalized_count: unfinalized.length,
    unfinalized_days_count: summaryByDate.length,
    unfinalized,
    summary_by_date: summaryByDate,
    error_message: errorMessage,
  };
}

module.exports = {
  getRelatedMonthBounds,
  evaluateRoomChotStatus,
  checkAttendanceFinalizedForRange,
};
