const assert = require('assert');
const {
  ACTIVITY_CONFIG,
  DEFAULT_BQL_MEMBERS,
  calculatePeriodSummary,
  calculatePayoutRows,
  numberToVietnameseWords,
} = require('../src/utils/kinhPhiHoatDong');

const bb = ACTIVITY_CONFIG.bong_ban;
const bbSummary = calculatePeriodSummary(
  bb,
  Array.from({ length: 100 }, (_, i) => ({ ma_hoc_sinh: `HS${i}`, so_tien: 90000 })),
  0
);
assert.strictEqual(bbSummary.doanh_thu, 9000000);
assert.strictEqual(bbSummary.trich_giu_lai, 1530000);
assert.strictEqual(bbSummary.hoa_don, 7470000);
assert.strictEqual(bbSummary.thue_tndn, 180000);
assert.strictEqual(bbSummary.co_so_vat_chat, 67500);
assert.strictEqual(bbSummary.quy_bql, -3417500);

const ta = ACTIVITY_CONFIG.tieng_anh;
const taSummary = calculatePeriodSummary(
  ta,
  Array.from({ length: 100 }, (_, i) => ({ ma_hoc_sinh: `HS${i}`, so_tien: 200000 })),
  0
);
assert.strictEqual(taSummary.doanh_thu, 20000000);
assert.strictEqual(taSummary.trich_giu_lai, 3000000);
assert.strictEqual(taSummary.hoa_don, 17000000);
assert.strictEqual(taSummary.thue_tndn, 400000);
assert.strictEqual(taSummary.co_so_vat_chat, 130000);

const payout = calculatePayoutRows(17000000, [
  { ho_ten: 'A', he_so: 5 },
  { ho_ten: 'B', he_so: 4, ngay_cong_chuan: 21, ngay_huong: 3 },
  { ho_ten: 'C', he_so: 8 },
]);
assert.strictEqual(payout.tong_he_so, 17);
assert.strictEqual(payout.rows[0].so_tien, 5000000);
assert.strictEqual(payout.rows[1].so_tien, 571428.57);

// Đối chiếu quỹ BQL tháng 05/2026 trong file chi thực tế: 5.258.612,50 đồng / tổng hệ số 17.
const sampleMay = calculatePayoutRows(5258612.5, DEFAULT_BQL_MEMBERS);
assert.strictEqual(sampleMay.tong_he_so, 17);
assert.strictEqual(sampleMay.don_gia_he_so, 309330.14705882355);
assert.strictEqual(sampleMay.tong_tien, 5258612.5);
assert.strictEqual(numberToVietnameseWords(8721292), 'Tám triệu bảy trăm hai mươi mốt nghìn hai trăm chín mươi hai đồng./.');

console.log('KinhPhiHoatDong utility tests: PASS');
