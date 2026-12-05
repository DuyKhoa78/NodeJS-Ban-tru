function isDirectCategory(cat) {
  const loai = cat?.loai_tinh || cat?.loai_tinh_toan || '';
  return loai === 'truc_tiep' || loai === 'nhap_truc_tiep';
}

/**
 * Quy tắc kế thừa các khoản phụ cấp nhập trực tiếp (loai_tinh: 'truc_tiep' | 'nhap_truc_tiep')
 * từ kỳ tổng hợp liền trước sang kỳ mới.
 *
 * - Nếu kỳ trước (prevCt) ở chế độ 'dinh_ky' (cố định hàng tháng):
 *   kế thừa nguyên số tiền, ghi chú và trạng thái tích chọn (duoc_chon) sang kỳ mới.
 *   (Nếu kỳ trước đã sửa về 0 đ thì kỳ mới cũng là 0 đ, không tự hồi phục baseline cũ.)
 * - Nếu kỳ trước là 'mot_lan' / '1_lan' / 'phat_sinh':
 *   vẫn mang số tiền & ghi chú sang kỳ mới nhưng tự động đặt duocChon = false
 *   để hiển thị đối chiếu trên bảng (gạch mờ) mà KHÔNG tính vào Tổng cộng, In, Xuất báo cáo hay Chốt kỳ.
 * - Nếu không có dữ liệu kỳ trước (!prevCt):
 *   + Khi hệ thống ĐÃ có kỳ trước đó (hasPriorKy = true): không tự hồi phục baseline cũ (trả về 0 đ),
 *     tránh trường hợp khoản đã bỏ về 0 đ bị nhảy lại ở các kỳ kế tiếp.
 *   + Khi là kỳ đầu tiên (hasPriorKy = false): giữ nguyên baseVals từ CSDL / baseline.
 */
function resolveDirectInheritance(cat, prevCt, baseVals, options = {}) {
  const isDirect = isDirectCategory(cat);
  const hasPriorKy = Boolean(options?.hasPriorKy);

  if (isDirect && !prevCt && hasPriorKy) {
    return {
      tienNguon: 0,
      tienNhap: 0,
      thanhTien: 0,
      duocChon: true,
      tanSuat: baseVals?.tanSuat || cat?.tan_suat || 'dinh_ky',
      ghiChu: '',
      nguonCapNhat: 'ke_thua_dinh_ky',
      inherited: true,
    };
  }

  if (!isDirect || !prevCt) {
    const baseAmt = baseVals.tienNhap > 0 ? baseVals.tienNhap : baseVals.tienNguon;
    return {
      tienNguon: baseVals.tienNguon,
      tienNhap: baseVals.tienNhap,
      thanhTien: baseAmt,
      duocChon: true,
      tanSuat: baseVals.tanSuat,
      ghiChu: '',
      nguonCapNhat: 'csdl_tu_dong',
      inherited: false,
    };
  }

  const rawTienNhap = parseFloat(prevCt.tien_nhap);
  const rawThanhTien = parseFloat(prevCt.thanh_tien);
  const rawAmt = (!isNaN(rawTienNhap) && rawTienNhap > 0)
    ? rawTienNhap
    : (!isNaN(rawThanhTien) ? Math.max(0, rawThanhTien) : 0);
  const prevGhiChu = prevCt.ghi_chu ? String(prevCt.ghi_chu) : '';
  const prevTanSuat = prevCt.tan_suat || cat?.tan_suat || 'dinh_ky';

  if (prevTanSuat === 'dinh_ky') {
    const duocChon = prevCt.duoc_chon !== false;
    return {
      tienNguon: duocChon ? rawAmt : 0,
      tienNhap: rawAmt,
      thanhTien: rawAmt,
      duocChon,
      tanSuat: 'dinh_ky',
      ghiChu: prevGhiChu,
      nguonCapNhat: 'ke_thua_dinh_ky',
      inherited: true,
    };
  }

  return {
    tienNguon: 0,
    tienNhap: rawAmt,
    thanhTien: rawAmt,
    duocChon: false,
    tanSuat: prevTanSuat === '1_lan' ? 'mot_lan' : prevTanSuat,
    ghiChu: prevGhiChu,
    nguonCapNhat: 'ke_thua_mot_lan',
    inherited: true,
  };
}

module.exports = {
  isDirectCategory,
  resolveDirectInheritance,
};
