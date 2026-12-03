const DEFAULT_TRANSITION_DATE = '2026-12-01';
const DEFAULT_NEW_SCHOOL_NAME = 'Trường THCS và THPT Lê Thị Hồng Gấm';
const DEFAULT_NEW_TITLE = 'Phó Hiệu Trưởng';
const DEFAULT_NEW_SIGNER = 'Huỳnh Đức Vịnh';
const DEFAULT_OLD_SCHOOL_SHORT = 'LÊ THỊ HỒNG GẤM';
const DEFAULT_OLD_TITLE = 'Giám Đốc';
const DEFAULT_OLD_SIGNER = 'Vũ Quốc Phong';
const DEFAULT_ADDRESS = '147 Pasteur, Phường Xuân Hòa, TP. Hồ Chí Minh';
const DEFAULT_TAX_CODE = '0305777633';

function getTodayVN() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date());
}

/**
 * Chuẩn hóa mốc ngày tham chiếu sang YYYY-MM-DD
 * Hỗ trợ: 'YYYY-MM-DD', 'YYYY-MM', Date, hoặc { tu_ngay, den_ngay }
 */
function normalizeRefDate(refDate) {
  if (!refDate) return getTodayVN();
  if (typeof refDate === 'object' && !(refDate instanceof Date)) {
    const pick = refDate.den_ngay || refDate.end || refDate.tu_ngay || refDate.start || refDate.ngay;
    return normalizeRefDate(pick);
  }
  if (refDate instanceof Date && !isNaN(refDate.getTime())) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(refDate);
  }
  const s = String(refDate).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  if (/^\d{4}-\d{2}$/.test(s)) return `${s}-01`;
  return getTodayVN();
}

function formatOldFullSchoolName(rawTen) {
  const s = String(rawTen || DEFAULT_OLD_SCHOOL_SHORT).trim();
  const upper = s.toUpperCase();
  if (upper.includes('TRƯỜNG') || upper.includes('TRUNG TÂM') || upper.includes('PHÂN HIỆU')) {
    return s;
  }
  if (upper.includes('THPT')) {
    return `Trường ${s}`;
  }
  return `Trường THPT ${s}`;
}

/**
 * Xác định tên trường & chức danh/người ký duyệt tương ứng theo mốc ngày áp dụng (mặc định >= 2026-12-01).
 * Nguyên tắc: Kể từ ngày áp dụng trở đi (ngày hiện tại/ngày xuất báo cáo >= mốc áp dụng, hoặc ngày dữ liệu >= mốc áp dụng),
 * mọi báo cáo & file xuất mới đều dùng tên trường mới và chức danh/người ký duyệt mới.
 */
function resolveSchoolInfoForDate(cauHinh = null, refDate = null) {
  const ch = cauHinh && typeof cauHinh.toJSON === 'function' ? cauHinh.toJSON() : (cauHinh || {});
  const today = getTodayVN();
  const cutoff = normalizeRefDate(ch.ngay_ap_dung_ten_moi || DEFAULT_TRANSITION_DATE);
  const target = normalizeRefDate(refDate);
  const isNewPeriod = today >= cutoff || target >= cutoff;

  const diaChi = (ch.dia_chi_truong && String(ch.dia_chi_truong).trim()) || DEFAULT_ADDRESS;
  const maSoThue = (ch.ma_so_thue && String(ch.ma_so_thue).trim()) || DEFAULT_TAX_CODE;
  const namHoc = ch.nam_hoc || '2026-2027';

  if (isNewPeriod) {
    const tenTruong = (ch.ten_truong_moi && String(ch.ten_truong_moi).trim()) || DEFAULT_NEW_SCHOOL_NAME;
    const chucVuKy = (ch.chuc_vu_ky_moi && String(ch.chuc_vu_ky_moi).trim()) || DEFAULT_NEW_TITLE;
    const nguoiKy = (ch.nguoi_ky_moi && String(ch.nguoi_ky_moi).trim()) || DEFAULT_NEW_SIGNER;

    return {
      is_new_period: true,
      ngay_ap_dung_ten_moi: cutoff,
      ref_date: target,
      nam_hoc: namHoc,
      so_gd: 'SỞ GIÁO DỤC VÀ ĐÀO TẠO TP. HỒ CHÍ MINH',
      ten_truong: tenTruong,
      ten_truong_upper: tenTruong.toUpperCase(),
      ten_truong_short: tenTruong.replace(/^Trường\s+/i, '').trim(),
      chuc_vu_ky: chucVuKy,
      chuc_vu_ky_upper: chucVuKy.toUpperCase(),
      nguoi_ky: nguoiKy,
      nguoi_phu_trach: nguoiKy,
      dia_chi_truong: diaChi,
      ma_so_thue: maSoThue,
    };
  }

  const tenTruongCu = formatOldFullSchoolName(ch.ten_truong);
  const nguoiKyCu = (ch.nguoi_phu_trach && String(ch.nguoi_phu_trach).trim()) || DEFAULT_OLD_SIGNER;

  return {
    is_new_period: false,
    ngay_ap_dung_ten_moi: cutoff,
    ref_date: target,
    nam_hoc: namHoc,
    so_gd: 'SỞ GIÁO DỤC VÀ ĐÀO TẠO TP. HỒ CHÍ MINH',
    ten_truong: tenTruongCu,
    ten_truong_upper: tenTruongCu.toUpperCase(),
    ten_truong_short: 'Phân hiệu THPT Lê Thị Hồng Gấm',
    chuc_vu_ky: DEFAULT_OLD_TITLE,
    chuc_vu_ky_upper: DEFAULT_OLD_TITLE.toUpperCase(),
    nguoi_ky: nguoiKyCu,
    nguoi_phu_trach: nguoiKyCu,
    dia_chi_truong: diaChi,
    ma_so_thue: maSoThue,
  };
}

module.exports = {
  DEFAULT_TRANSITION_DATE,
  DEFAULT_NEW_SCHOOL_NAME,
  DEFAULT_NEW_TITLE,
  DEFAULT_NEW_SIGNER,
  DEFAULT_OLD_TITLE,
  DEFAULT_OLD_SIGNER,
  DEFAULT_ADDRESS,
  DEFAULT_TAX_CODE,
  getTodayVN,
  normalizeRefDate,
  resolveSchoolInfoForDate,
};
