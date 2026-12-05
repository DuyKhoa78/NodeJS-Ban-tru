/**
 * Quy tắc tính công cho 2 nhiệm vụ chuyên trách tách riêng khỏi lịch trực phòng:
 *  - y_te: Công tác Y tế — Mai Quỳnh Châu (ĐG mặc định 70.000đ/ngày, tách khỏi Giám sát HT.A)
 *  - thiet_bi: Công tác Thiết bị điện — Trần Nhật Tân (ĐG mặc định 100.000đ/ngày, tách khỏi Ca Ăn/Ngủ thường)
 *
 * Lưu trong bảng nghiepvu_diemdanh_y_te (ngay, loai_cong_tac):
 *  - Với mỗi ngày bán trú có Ca Ăn (activeDates): mặc định Có mặt nếu chưa có bản ghi ghi nhận vắng.
 *  - Nếu có bản ghi với co_mat = false thì KHÔNG tính ngày đó.
 *  - Nếu có bản ghi với co_mat = true vào ngày ngoài Ca Ăn vẫn tính ngày đó.
 *  - Khi kỳ chưa có ngày bán trú nào và chưa có bản ghi nào -> 0 ngày, 0đ.
 */

const DEFAULT_DON_GIA_Y_TE = 70000;
const DEFAULT_DON_GIA_THIET_BI = 100000;
const Y_TE_DEFAULT_NAME = 'Mai Quỳnh Châu';
const THIET_BI_DEFAULT_NAME = 'Trần Nhật Tân';

function removeVietnameseAccents(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
}

function isMaiQuynhChauName(name) {
  const clean = removeVietnameseAccents(name).toLowerCase().replace(/\s+/g, ' ').trim();
  if (!clean) return false;
  return (
    clean.includes('mai quynh chau') ||
    clean.includes('quynh chau') ||
    clean === 'chau' ||
    clean.endsWith(' chau')
  );
}

function isTranNhatTanName(name) {
  const clean = removeVietnameseAccents(name).toLowerCase().replace(/\s+/g, ' ').trim();
  if (!clean) return false;
  return clean.includes('tran nhat tan') || clean.includes('nhat tan');
}

/**
 * Tính danh sách ngày Có mặt và tổng tiền cho 1 loại công tác ('y_te' hoặc 'thiet_bi').
 */
function computeYTeStats(
  activeDatesIterable,
  yTeRecords = [],
  donGia = DEFAULT_DON_GIA_Y_TE,
  teacherInfo = null,
  loaiCongTac = 'y_te'
) {
  const targetLoai = loaiCongTac === 'thiet_bi' ? 'thiet_bi' : 'y_te';
  const defaultUnit = targetLoai === 'thiet_bi' ? DEFAULT_DON_GIA_THIET_BI : DEFAULT_DON_GIA_Y_TE;
  const defaultName = targetLoai === 'thiet_bi' ? THIET_BI_DEFAULT_NAME : Y_TE_DEFAULT_NAME;

  const unitPrice = Number(donGia) > 0 ? Number(donGia) : defaultUnit;
  const activeDatesSet = new Set(
    Array.from(activeDatesIterable || [])
      .filter((d) => typeof d === 'string' && d.length >= 10)
      .map((d) => d.slice(0, 10))
  );

  const filteredRecords = (yTeRecords || []).filter(
    (rec) => (rec?.loai_cong_tac || 'y_te') === targetLoai
  );

  const recordMap = {};
  for (const rec of filteredRecords) {
    if (!rec || !rec.ngay) continue;
    const d = String(rec.ngay).slice(0, 10);
    recordMap[d] = rec;
  }

  const allCandidateDates = Array.from(
    new Set([...activeDatesSet, ...Object.keys(recordMap)])
  ).sort();

  const presentDates = [];
  const absentDates = [];
  const dailyDetails = [];

  for (const dateStr of allCandidateDates) {
    const rec = recordMap[dateStr];
    const hasBoarding = activeDatesSet.has(dateStr);
    const hasExplicitRecord = Boolean(rec);
    const coMat = hasExplicitRecord ? rec.co_mat !== false : hasBoarding;

    if (coMat) {
      presentDates.push(dateStr);
    } else if (hasBoarding || hasExplicitRecord) {
      absentDates.push(dateStr);
    }

    if (hasBoarding || hasExplicitRecord) {
      dailyDetails.push({
        ngay: dateStr,
        loai_cong_tac: targetLoai,
        has_boarding: hasBoarding,
        exists_in_db: hasExplicitRecord,
        co_mat: coMat,
        ghi_chu: rec?.ghi_chu || '',
      });
    }
  }

  const totalDays = presentDates.length;
  const totalMoney = totalDays * unitPrice;
  const hoTen = teacherInfo?.ho_ten || defaultName;
  const maGvId = teacherInfo?.id || null;
  const soTaiKhoan = teacherInfo?.so_tai_khoan || '';

  return {
    loaiCongTac: targetLoai,
    hoTen,
    maGvId,
    soTaiKhoan,
    presentDates,
    absentDates,
    dailyDetails,
    hasRealData: activeDatesSet.size > 0 || filteredRecords.length > 0,
    totalDays,
    totalMoney,
    donGia: unitPrice,
  };
}

/**
 * Tạo payload chuẩn cho "BẢNG CHẤM CÔNG CÔNG TÁC Y TẾ VÀ CÔNG TÁC THIẾT BỊ ĐIỆN"
 * gồm 2 người: Mai Quỳnh Châu (Công tác Y tế) và Trần Nhật Tân (Công tác thiết bị điện).
 */
function buildYTeReportPayload(
  workDays = [],
  yTeRecords = [],
  donGiaYTe = DEFAULT_DON_GIA_Y_TE,
  chauTeacher = null,
  donGiaThietBi = DEFAULT_DON_GIA_THIET_BI,
  tanTeacher = null
) {
  const safeWorkDays = Array.isArray(workDays) ? workDays : [];
  const activeDates = safeWorkDays.map((w) => w.dateStr).filter(Boolean);

  const statsYTe = computeYTeStats(activeDates, yTeRecords, donGiaYTe, chauTeacher, 'y_te');
  const statsThietBi = computeYTeStats(activeDates, yTeRecords, donGiaThietBi, tanTeacher, 'thiet_bi');

  const presentYTeSet = new Set(statsYTe.presentDates);
  const presentTbSet = new Set(statsThietBi.presentDates);

  const workDateSet = new Set(activeDates);
  const extraWorkDays = [];
  const allPresentExtra = new Set([...statsYTe.presentDates, ...statsThietBi.presentDates]);
  for (const d of allPresentExtra) {
    if (!workDateSet.has(d)) {
      const dt = new Date(d + 'T00:00:00');
      const dow = dt.getDay();
      const dowStr = dow === 1 ? '2' : dow === 2 ? '3' : dow === 3 ? '4' : dow === 4 ? '5' : dow === 5 ? '6' : dow === 6 ? '7' : 'CN';
      const parts = d.split('-');
      extraWorkDays.push({
        dateStr: d,
        dowStr,
        dayMonth: `${parts[2]}/${parts[1]}`,
        day: parseInt(parts[2], 10),
      });
    }
  }

  const yTeWorkDays = [...safeWorkDays, ...extraWorkDays].sort((a, b) => a.dateStr.localeCompare(b.dateStr));
  const hasAnyRealData = statsYTe.hasRealData || statsThietBi.hasRealData;

  const yTeRow = {
    id: statsYTe.maGvId || 'y_te_mai_quynh_chau',
    ma_gv_id: statsYTe.maGvId,
    loai_cong_tac: 'y_te',
    ho_ten: statsYTe.hoTen,
    ho_ten_hien_thi: statsYTe.hoTen,
    so_tai_khoan: statsYTe.soTaiKhoan,
    nhiem_vu_label: 'Công tác Y tế',
    ngay_y_te: statsYTe.presentDates,
    ngay_vang_y_te: statsYTe.absentDates,
    so_ca: statsYTe.totalDays,
    don_gia: statsYTe.donGia,
    thanh_tien: statsYTe.totalMoney,
  };

  const thietBiRow = {
    id: statsThietBi.maGvId || 'thiet_bi_tran_nhat_tan',
    ma_gv_id: statsThietBi.maGvId,
    loai_cong_tac: 'thiet_bi',
    ho_ten: statsThietBi.hoTen,
    ho_ten_hien_thi: statsThietBi.hoTen,
    so_tai_khoan: statsThietBi.soTaiKhoan,
    nhiem_vu_label: 'Công tác thiết bị điện',
    ngay_y_te: statsThietBi.presentDates,
    ngay_vang_y_te: statsThietBi.absentDates,
    so_ca: statsThietBi.totalDays,
    don_gia: statsThietBi.donGia,
    thanh_tien: statsThietBi.totalMoney,
  };

  const yTeList = hasAnyRealData ? [yTeRow, thietBiRow] : [];
  const alignedDailyTotalsYTe = yTeWorkDays.map(
    (wd) => (presentYTeSet.has(wd.dateStr) ? 1 : 0) + (presentTbSet.has(wd.dateStr) ? 1 : 0)
  );

  return {
    yTeWorkDays,
    yTeList,
    dailyTotalsYTe: alignedDailyTotalsYTe,
    totalDaysYTe: statsYTe.totalDays,
    totalMoneyYTe: statsYTe.totalMoney,
    totalDaysThietBi: statsThietBi.totalDays,
    totalMoneyThietBi: statsThietBi.totalMoney,
    totalDaysCombined: statsYTe.totalDays + statsThietBi.totalDays,
    stats: statsYTe,
    statsThietBi,
  };
}

module.exports = {
  DEFAULT_DON_GIA_Y_TE,
  DEFAULT_DON_GIA_THIET_BI,
  Y_TE_DEFAULT_NAME,
  THIET_BI_DEFAULT_NAME,
  isMaiQuynhChauName,
  isTranNhatTanName,
  computeYTeStats,
  buildYTeReportPayload,
};
