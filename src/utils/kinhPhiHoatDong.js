const crypto = require('crypto');

const ACTIVITY_CONFIG = Object.freeze({
  bong_ban: {
    label: 'Câu lạc bộ Bóng bàn',
    shortLabel: 'Bóng bàn',
    don_gia: 90000,
    ty_le_trich: 17,
    ty_le_hoa_don: 83,
    ty_le_thue_tndn: 2,
    ty_le_csvc: 5,
    tien_to_truong: 500000,
    so_lop_gvcn: 29,
    muc_gvcn_lop: 150000,
    tien_gvcn: 4350000,
  },
  tieng_anh: {
    label: 'Tiếng Anh với người nước ngoài',
    shortLabel: 'Tiếng Anh',
    don_gia: 200000,
    ty_le_trich: 15,
    ty_le_hoa_don: 85,
    ty_le_thue_tndn: 2,
    ty_le_csvc: 5,
    tien_to_truong: 500000,
    so_lop_gvcn: 29,
    muc_gvcn_lop: 150000,
    tien_gvcn: 4350000,
  },
  ai: {
    label: 'Chương trình Trí tuệ nhân tạo (AI)',
    shortLabel: 'AI',
    don_gia: 100000,
    ty_le_trich: 17,
    ty_le_hoa_don: 83,
    ty_le_thue_tndn: 2,
    ty_le_csvc: 5,
    tien_to_truong: 500000,
    so_lop_gvcn: 29,
    muc_gvcn_lop: 150000,
    tien_gvcn: 4350000,
  },
});

const DEFAULT_BQL_MEMBERS = Object.freeze([
  { ma_nhan_su: 'G002', ho_ten: 'Vũ Quốc Phong', nhiem_vu: 'Giám đốc', he_so: 5, so_tai_khoan: '123698898888' },
  { ma_nhan_su: 'G077', ho_ten: 'Huỳnh Đức Vịnh', nhiem_vu: 'Phó Giám đốc', he_so: 4, so_tai_khoan: '0909930164' },
  { ma_nhan_su: '', ho_ten: 'Trần Thị Hồng Cẩm', nhiem_vu: 'Phụ trách kế toán', he_so: 3, so_tai_khoan: '060325382506' },
  { ma_nhan_su: 'G048', ho_ten: 'Võ Phượng Loan', nhiem_vu: 'Thủ quỹ', he_so: 0.5, so_tai_khoan: '0902900058' },
  { ma_nhan_su: '', ho_ten: 'Phạm Thị Thanh Hà', nhiem_vu: 'TTVP', he_so: 0.5, so_tai_khoan: '0903832423' },
]);

const SUBJECT_LEADS = Object.freeze({
  bong_ban: { ho_ten: 'Cao Thị Mai Huệ', nhiem_vu: 'Tổ Trưởng Bộ Môn Thể Dục /QPAN', so_tai_khoan: '060275595589' },
  tieng_anh: { ho_ten: 'Phan Khánh Vân', nhiem_vu: 'Tổ Trưởng Bộ Môn Tiếng Anh', so_tai_khoan: '0906096099' },
  ai: { ho_ten: 'Tổ trưởng Bộ môn AI', nhiem_vu: 'Tổ Trưởng Bộ Môn Tin học / AI', so_tai_khoan: '' },
});

function asMoney(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

function asPercent(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function buildSourceSignature(row) {
  const raw = [
    String(row.ma_hoc_sinh || '').trim().toUpperCase(),
    String(row.ngay_thu || '').trim(),
    String(row.so_chung_tu || '').trim().toUpperCase(),
    asMoney(row.so_tien),
  ].join('|');
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

function calculatePeriodSummary(period, transactions = [], actualPayout = 0) {
  const unitFee = asMoney(period.don_gia);
  const manualStudents = Math.max(0, Math.round(Number(period.so_hs_thu_cong) || 0));
  const manualRevenue = Math.max(0, asMoney(period.doanh_thu_thu_cong));
  const hasTransactions = manualStudents === 0 && Array.isArray(transactions) && transactions.length > 0;

  const revenue =
    manualRevenue > 0
      ? manualRevenue
      : hasTransactions
      ? transactions.reduce((sum, row) => sum + asMoney(row.so_tien), 0)
      : asMoney(manualStudents * unitFee);
  const uniqueStudents = hasTransactions
    ? new Set(transactions.map((row) => String(row.ma_hoc_sinh || '').trim()).filter(Boolean)).size
    : manualStudents;

  const retainedRate = asPercent(period.ty_le_trich);
  const taxRate = asPercent(period.ty_le_thue_tndn);
  const facilityRate = asPercent(period.ty_le_csvc);

  const retained = asMoney((revenue * retainedRate) / 100);
  const invoice = asMoney(revenue - retained);
  const tax = asMoney((revenue * taxRate) / 100);
  const facilityBase = retained - tax;
  const facility = asMoney((facilityBase * facilityRate) / 100);
  const subjectLead = asMoney(period.tien_to_truong);
  const homeroom = asMoney(period.tien_gvcn);
  const managementPool = asMoney(retained - tax - facility - subjectLead - homeroom);
  const actual = asMoney(actualPayout);

  return {
    so_giao_dich: hasTransactions ? transactions.length : 0,
    so_hoc_sinh: uniqueStudents,
    tu_danh_sach_hs: hasTransactions,
    so_luot_thu_quy_doi: unitFee > 0 ? revenue / unitFee : 0,
    doanh_thu: revenue,
    trich_giu_lai: retained,
    hoa_don: invoice,
    thue_tndn: tax,
    co_so_vat_chat: facility,
    tien_to_truong: subjectLead,
    tien_gvcn: homeroom,
    quy_bql: managementPool,
    tong_chi_ke_hoach: invoice + tax + facility + subjectLead + homeroom + managementPool,
    da_lap_bang_chi: actual,
    con_lai_chua_chi: asMoney(managementPool - actual),
  };
}

function calculatePayoutRows(pool, rows = []) {
  const safePool = Math.max(0, Math.round(Number(pool) || 0));
  const activeRows = rows.filter((row) => row && row.kich_hoat !== false && String(row.ho_ten || '').trim());
  const totalCoefficient = activeRows.reduce((sum, row) => {
    const hs = Number(row.he_so) || 0;
    return hs > 0 ? sum + hs : sum;
  }, 0);
  const coefficientValue = totalCoefficient > 0 ? safePool / totalCoefficient : 0;

  let hasCustomBqlAdjustment = false;
  let firstBqlIdx = -1;

  const calculated = activeRows.map((row, index) => {
    const hs = Math.max(0, Number(row.he_so) || 0);
    if (hs > 0) {
      if (firstBqlIdx === -1) firstBqlIdx = index;
      const standardDays = Number(row.ngay_cong_chuan) || 0;
      const benefitDays =
        row.ngay_huong === '' || row.ngay_huong === null || row.ngay_huong === undefined
          ? NaN
          : Number(row.ngay_huong);
      const benefitRatio = standardDays > 0 && Number.isFinite(benefitDays)
        ? Math.max(0, benefitDays) / standardDays
        : 1;
      const adjustment = Math.round(Number(row.tien_dieu_chinh) || 0);
      if (Math.abs(benefitRatio - 1) > 1e-6 || adjustment !== 0) {
        hasCustomBqlAdjustment = true;
      }
      const amount = Math.round(hs * coefficientValue * benefitRatio + adjustment);
      return { ...row, stt: index + 1, he_so: hs, so_tien: amount };
    }
    const fixedAmount = Math.round(Number(row.so_tien) || 0);
    return { ...row, stt: index + 1, he_so: 0, so_tien: fixedAmount };
  });

  if (firstBqlIdx >= 0 && !hasCustomBqlAdjustment && safePool > 0) {
    const sumBql = calculated.reduce(
      (sum, row) => sum + ((Number(row.he_so) || 0) > 0 ? Math.round(Number(row.so_tien) || 0) : 0),
      0
    );
    const diff = safePool - sumBql;
    if (diff !== 0 && Math.abs(diff) <= 50) {
      calculated[firstBqlIdx] = {
        ...calculated[firstBqlIdx],
        so_tien: Math.max(0, calculated[firstBqlIdx].so_tien + diff),
      };
    }
  }

  const tongTienBql = calculated.reduce(
    (sum, row) => sum + ((Number(row.he_so) || 0) > 0 ? Math.round(Number(row.so_tien) || 0) : 0),
    0
  );

  return {
    tong_he_so: totalCoefficient,
    don_gia_he_so: Math.round(coefficientValue * 100) / 100,
    rows: calculated,
    tong_tien_bql: tongTienBql,
    tong_tien: calculated.reduce((sum, row) => sum + Math.round(Number(row.so_tien) || 0), 0),
  };
}

const DIGITS = ['không', 'một', 'hai', 'ba', 'bốn', 'năm', 'sáu', 'bảy', 'tám', 'chín'];

function readTriple(value, forceFull = false) {
  const hundred = Math.floor(value / 100);
  const ten = Math.floor((value % 100) / 10);
  const unit = value % 10;
  const parts = [];
  if (hundred > 0 || forceFull) parts.push(`${DIGITS[hundred]} trăm`);
  if (ten > 1) {
    parts.push(`${DIGITS[ten]} mươi`);
    if (unit === 1) parts.push('mốt');
    else if (unit === 5) parts.push('lăm');
    else if (unit > 0) parts.push(DIGITS[unit]);
  } else if (ten === 1) {
    parts.push('mười');
    if (unit === 5) parts.push('lăm');
    else if (unit > 0) parts.push(DIGITS[unit]);
  } else if (unit > 0) {
    if (hundred > 0 || forceFull) parts.push('lẻ');
    parts.push(DIGITS[unit]);
  }
  return parts.join(' ');
}

function numberToVietnameseWords(value) {
  let amount = Math.round(Math.abs(Number(value) || 0));
  if (amount === 0) return 'Không đồng./.';
  const scales = ['', 'nghìn', 'triệu', 'tỷ', 'nghìn tỷ', 'triệu tỷ'];
  const groups = [];
  while (amount > 0) {
    groups.push(amount % 1000);
    amount = Math.floor(amount / 1000);
  }
  const parts = [];
  for (let i = groups.length - 1; i >= 0; i -= 1) {
    if (groups[i] === 0) continue;
    const forceFull = i < groups.length - 1 && groups[i] < 100;
    parts.push(readTriple(groups[i], forceFull));
    if (scales[i]) parts.push(scales[i]);
  }
  const text = `${parts.join(' ').replace(/\s+/g, ' ').trim()} đồng./.`;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

module.exports = {
  ACTIVITY_CONFIG,
  DEFAULT_BQL_MEMBERS,
  SUBJECT_LEADS,
  asMoney,
  buildSourceSignature,
  calculatePeriodSummary,
  calculatePayoutRows,
  numberToVietnameseWords,
};
