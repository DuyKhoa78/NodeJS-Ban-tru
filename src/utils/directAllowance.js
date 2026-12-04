/**
 * Quy tắc kế thừa các khoản phụ cấp nhập trực tiếp (loai_tinh: 'truc_tiep' | 'nhap_truc_tiep')
 * từ kỳ tổng hợp liền trước sang kỳ mới.
 *
 * - Nếu kỳ trước (prevCt) ở chế độ 'dinh_ky' (cố định hàng tháng):
 *   kế thừa nguyên số tiền (nếu đang được tích chọn duoc_chon !== false) và ghi chú sang kỳ mới.
 *   (Nếu kỳ trước đã sửa về 0 đ hoặc bỏ tích chọn thì kỳ mới cũng là 0 đ, không tự hồi phục baseline cũ.)
 * - Nếu kỳ trước là 'mot_lan' / '1_lan' / 'phat_sinh':
 *   kỳ mới tự động về 0 đ (không kế thừa khoản phát sinh 1 lần).
 * - Nếu không có dữ liệu kỳ trước (!prevCt): giữ nguyên baseVals từ CSDL / baseline.
 */
function resolveDirectInheritance(cat, prevCt, baseVals) {
  const loai = cat?.loai_tinh || cat?.loai_tinh_toan || '';
  const isDirect = loai === 'truc_tiep' || loai === 'nhap_truc_tiep';
  if (!isDirect || !prevCt) {
    return {
      tienNguon: baseVals.tienNguon,
      tienNhap: baseVals.tienNhap,
      tanSuat: baseVals.tanSuat,
      ghiChu: '',
      inherited: false,
    };
  }

  const prevTanSuat = prevCt.tan_suat || cat?.tan_suat || 'dinh_ky';
  if (prevTanSuat === 'dinh_ky') {
    const rawTienNhap = parseFloat(prevCt.tien_nhap);
    const rawThanhTien = parseFloat(prevCt.thanh_tien);
    const rawAmt = (!isNaN(rawTienNhap) && rawTienNhap > 0)
      ? rawTienNhap
      : (!isNaN(rawThanhTien) ? rawThanhTien : 0);
    const effectiveAmt = prevCt.duoc_chon === false ? 0 : Math.max(0, rawAmt);
    return {
      tienNguon: effectiveAmt,
      tienNhap: effectiveAmt,
      tanSuat: 'dinh_ky',
      ghiChu: prevCt.ghi_chu ? String(prevCt.ghi_chu) : '',
      inherited: true,
    };
  }

  return {
    tienNguon: 0,
    tienNhap: 0,
    tanSuat: cat?.tan_suat || 'dinh_ky',
    ghiChu: '',
    inherited: true,
  };
}

module.exports = {
  resolveDirectInheritance,
};
