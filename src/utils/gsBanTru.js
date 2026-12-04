/**
 * Quy tắc tính công Trực Giám sát Bán trú (gs_ban_tru — ĐG mặc định 250.000đ/ngày):
 *  - Vũ Quốc Phong : Thứ 2 (dow = 1), Thứ 3 (dow = 2)
 *  - Huỳnh Đức Vịnh: Thứ 4 (dow = 3), Thứ 5 (dow = 4)
 *
 * Chỉ đếm những ngày thực sự có tổ chức bán trú trong khoảng ngày (từ danh sách ngày có phân công trực ăn,
 * tự động loại trừ ngày nghỉ lễ/không bán trú).
 */

const DEFAULT_DON_GIA_GS_BAN_TRU = 250000;

const GS_BAN_TRU_SCHEDULE = {
  vu_quoc_phong: {
    ho_ten: 'Vũ Quốc Phong',
    dows: [1, 2], // Thứ 2, Thứ 3
    label: 'Thứ 2, 3',
  },
  huynh_duc_vinh: {
    ho_ten: 'Huỳnh Đức Vịnh',
    dows: [3, 4], // Thứ 4, Thứ 5
    label: 'Thứ 4, 5',
  },
};

/**
 * Lấy thứ trong tuần theo lịch dương (0=CN, 1=T2, 2=T3, 3=T4, 4=T5, 5=T6, 6=T7)
 * từ chuỗi 'YYYY-MM-DD', hoàn toàn không phụ thuộc múi giờ server.
 */
function getDayOfWeekFromYMD(dateStr) {
  if (!dateStr || typeof dateStr !== 'string') return -1;
  const parts = dateStr.slice(0, 10).split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return -1;
  const [y, m, d] = parts;
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

function isVuQuocPhongName(name) {
  const clean = String(name || '').trim().toLowerCase();
  return clean.includes('vũ quốc phong') || clean.includes('quốc phong');
}

function isHuynhDucVinhName(name) {
  const clean = String(name || '').trim().toLowerCase();
  return clean.includes('huỳnh đức vịnh') || clean.includes('đức vịnh');
}

/**
 * Từ tập các ngày bán trú thực tế ('YYYY-MM-DD'), tách lịch giám sát bán trú:
 *  - Vũ Quốc Phong: các ngày Thứ 2, Thứ 3 -> soNgayGsPhong × donGia
 *  - Huỳnh Đức Vịnh: các ngày Thứ 4, Thứ 5 -> soNgayGsVinh × donGia
 */
function computeGsBanTruStats(activeDatesIterable, donGia = DEFAULT_DON_GIA_GS_BAN_TRU) {
  const uniqueSorted = Array.from(
    new Set(Array.from(activeDatesIterable || []).filter((d) => typeof d === 'string' && d.length >= 10))
  ).sort();

  const phongDates = [];
  const vinhDates = [];

  for (const dateStr of uniqueSorted) {
    const dow = getDayOfWeekFromYMD(dateStr);
    if (dow === 1 || dow === 2) {
      phongDates.push(dateStr);
    } else if (dow === 3 || dow === 4) {
      vinhDates.push(dateStr);
    }
  }

  const unitPrice = Number(donGia) > 0 ? Number(donGia) : DEFAULT_DON_GIA_GS_BAN_TRU;
  const soNgayGsPhong = phongDates.length;
  const soNgayGsVinh = vinhDates.length;

  return {
    phongDates,
    vinhDates,
    soNgayGsPhong,
    soNgayGsVinh,
    tienGsPhong: soNgayGsPhong * unitPrice,
    tienGsVinh: soNgayGsVinh * unitPrice,
    donGia: unitPrice,
  };
}

module.exports = {
  DEFAULT_DON_GIA_GS_BAN_TRU,
  GS_BAN_TRU_SCHEDULE,
  getDayOfWeekFromYMD,
  isVuQuocPhongName,
  isHuynhDucVinhName,
  computeGsBanTruStats,
};
