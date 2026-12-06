const path = require('path');
const express = require('express');
const router = express.Router();
const multer = require('multer');
const sharp = require('sharp');
const ExcelJS = require('exceljs');
const { Op } = require('sequelize');
const {
  ThucDon,
  ThucDonTuan,
  CauHinhTuan,
  CauHinhHeThong,
  LichSuThaoTac,
  sequelize,
} = require('../models');
const { loginRequired, attachUser, roleRequired } = require('../middleware/auth');
const { resolveSchoolInfoForDate } = require('../utils/schoolInfo');
const {
  getVietnamTodayStr,
  isValidDateStr,
  addDaysStr,
  getMondayOfWeekStr,
  checkTeacherDutyForDate,
  checkTeacherDutyForWeek,
  findNearestDutyWeek,
} = require('../utils/teacherDuty');

router.use(attachUser);

const THU_LABELS = ['Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu'];
const ALLOWED_IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.jfif']);
const ALLOWED_EXCEL_EXT = new Set(['.xlsx', '.xls', '.csv']);

const uploadImage = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024, // Tối đa 10MB trước khi nén
    files: 1,
  },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const mimeOk = typeof file.mimetype === 'string' && file.mimetype.startsWith('image/');
    if (mimeOk || ALLOWED_IMAGE_EXT.has(ext)) {
      cb(null, true);
    } else {
      cb(new Error('Vui lòng chỉ tải lên file hình ảnh (JPG, PNG, WebP, GIF).'));
    }
  },
});

const uploadExcel = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024,
    files: 1,
  },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (ALLOWED_EXCEL_EXT.has(ext)) {
      cb(null, true);
    } else {
      cb(new Error('Vui lòng chọn file Excel (.xlsx, .xls) hoặc .csv.'));
    }
  },
});

const optionalImageUpload = (req, res, next) => {
  if (req.is('multipart/form-data')) {
    return uploadImage.single('image')(req, res, (err) => {
      if (err) {
        return res.status(400).json({ ok: false, error: err.message });
      }
      return next();
    });
  }
  return next();
};

const optionalExcelUpload = (req, res, next) => {
  if (req.is('multipart/form-data')) {
    return uploadExcel.single('file')(req, res, (err) => {
      if (err) {
        return res.status(400).json({ ok: false, error: err.message });
      }
      return next();
    });
  }
  return next();
};

async function compressImageToDataUri(buffer, maxDim = 1400, quality = 82) {
  try {
    const output = await sharp(buffer)
      .rotate()
      .resize({ width: maxDim, height: maxDim, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality, mozjpeg: true })
      .toBuffer();
    return `data:image/jpeg;base64,${output.toString('base64')}`;
  } catch (err) {
    console.error('Menu image compress error:', err.message);
    throw new Error('Không thể xử lý hình ảnh. Vui lòng chọn ảnh định dạng JPG, PNG hoặc WebP hợp lệ.');
  }
}

function cleanText(val) {
  if (val === undefined || val === null) return null;
  const s = String(val).trim();
  return s.length > 0 ? s : null;
}

function normalizeTextKey(val) {
  return String(val || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd')
    .toLowerCase()
    .trim();
}

function getDayOfWeekUTC(dateStr) {
  if (!isValidDateStr(dateStr)) return -1;
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0=CN, 1=T2..4=T5..5=T6
}

function normalizeLoaiBua(rawLoai, ngay = null, monCanh = null, monXao = null) {
  const key = normalizeTextKey(rawLoai);
  if (
    key === 'mon_nuoc' ||
    key.includes('khong com') ||
    key.includes('khong an com') ||
    key.includes('mon nuoc') ||
    key.includes('bun') ||
    key.includes('banh canh') ||
    key.includes('pho') ||
    key.includes('hu tieu') ||
    key.includes('doi vi')
  ) {
    return 'mon_nuoc';
  }
  if (key === 'com' || key.includes('an com') || key.includes('bua com')) {
    return 'com';
  }
  // Nếu không chỉ rõ loại bữa: Thứ 5 mà không có canh/xào thì mặc định là không ăn cơm
  if (!key && ngay && getDayOfWeekUTC(ngay) === 4 && !cleanText(monCanh) && !cleanText(monXao)) {
    return 'mon_nuoc';
  }
  return 'com';
}

function hasMenuContent(row) {
  if (!row) return false;
  return Boolean(
    row.mon_man ||
    row.mon_phu ||
    row.mon_canh ||
    row.mon_xao ||
    row.ghi_chu ||
    row.hinh_anh
  );
}

function isAdminUser(user) {
  return Boolean(user && (user.is_superuser || user.role === 'admin' || user.is_admin));
}

function fmtDMY(iso) {
  if (!isValidDateStr(iso)) return '';
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

function parseFlexibleDate(val, fallbackMonday = null, thuVal = null) {
  if (val instanceof Date && !isNaN(val.getTime())) {
    const y = val.getUTCFullYear();
    const m = String(val.getUTCMonth() + 1).padStart(2, '0');
    const d = String(val.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  if (typeof val === 'number' && val > 20000 && val < 80000) {
    // Excel serial date
    const utcMs = Math.round((val - 25569) * 86400 * 1000);
    const dt = new Date(utcMs);
    if (!isNaN(dt.getTime())) {
      return dt.toISOString().slice(0, 10);
    }
  }
  const s = String(val || '').trim();
  if (isValidDateStr(s)) return s;

  // DD/MM/YYYY or D/M/YYYY or DD-MM-YYYY
  const dmy = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/);
  if (dmy) {
    const dd = dmy[1].padStart(2, '0');
    const mm = dmy[2].padStart(2, '0');
    const yyyy = dmy[3].length === 2 ? `20${dmy[3]}` : dmy[3];
    const iso = `${yyyy}-${mm}-${dd}`;
    if (isValidDateStr(iso)) return iso;
  }

  // Ánh xạ theo Thứ nếu có fallbackMonday
  if (fallbackMonday && isValidDateStr(fallbackMonday)) {
    const k = normalizeTextKey(thuVal || s);
    if (k.includes('thu 2') || k.includes('thu hai') || k === 't2' || k === '2') return addDaysStr(fallbackMonday, 0);
    if (k.includes('thu 3') || k.includes('thu ba') || k === 't3' || k === '3') return addDaysStr(fallbackMonday, 1);
    if (k.includes('thu 4') || k.includes('thu tu') || k === 't4' || k === '4') return addDaysStr(fallbackMonday, 2);
    if (k.includes('thu 5') || k.includes('thu nam') || k === 't5' || k === '5') return addDaysStr(fallbackMonday, 3);
    if (k.includes('thu 6') || k.includes('thu sau') || k === 't6' || k === '6') return addDaysStr(fallbackMonday, 4);
  }
  return null;
}

async function parseExcelBufferToItems(buffer, fallbackMonday) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const ws = wb.worksheets[0];
  if (!ws) throw new Error('File Excel không có sheet dữ liệu nào.');

  const rows = [];
  ws.eachRow((row) => {
    const vals = [];
    for (let c = 1; c <= row.cellCount; c++) {
      const cellVal = row.getCell(c).value;
      if (cellVal && typeof cellVal === 'object' && cellVal.richText) {
        vals.push(cellVal.richText.map((r) => r.text).join(''));
      } else if (cellVal && typeof cellVal === 'object' && cellVal.result !== undefined) {
        vals.push(cellVal.result);
      } else {
        vals.push(cellVal);
      }
    }
    rows.push(vals);
  });

  if (rows.length === 0) return [];

  // Tìm hàng tiêu đề (bỏ qua dòng tiêu đề/hướng dẫn gộp ô dài > 55 ký tự)
  let headerIdx = -1;
  let colMap = {};
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    const candidateMap = {};
    const keys = rows[i].map((v) => {
      const raw = String(v ?? '').trim();
      if (!raw || raw.length > 55) return '';
      return normalizeTextKey(raw);
    });
    keys.forEach((k, idx) => {
      if (!k) return;
      if (k.includes('ngay') && candidateMap.ngay === undefined) candidateMap.ngay = idx;
      else if ((k === 'thu' || k.includes('thu trong tuan')) && candidateMap.thu === undefined) candidateMap.thu = idx;
      else if (k.includes('loai') && candidateMap.loai_bua === undefined) candidateMap.loai_bua = idx;
      else if ((k.includes('mon chinh') || k.includes('mon 1') || k.includes('mon man')) && candidateMap.mon_man === undefined) candidateMap.mon_man = idx;
      else if ((k.includes('mon phu') || k.includes('mon 2')) && candidateMap.mon_phu === undefined) candidateMap.mon_phu = idx;
      else if (k.includes('canh') && candidateMap.mon_canh === undefined) candidateMap.mon_canh = idx;
      else if ((k.includes('xao') || k.includes('rau')) && candidateMap.mon_xao === undefined) candidateMap.mon_xao = idx;
      else if (k.includes('ghi chu') && candidateMap.ghi_chu === undefined) candidateMap.ghi_chu = idx;
    });
    const matchedCols = Object.keys(candidateMap).length;
    if (candidateMap.mon_man !== undefined && matchedCols >= 2) {
      headerIdx = i;
      colMap = candidateMap;
      break;
    }
  }

  const items = [];
  if (headerIdx >= 0 && colMap.mon_man !== undefined) {
    for (let r = headerIdx + 1; r < rows.length; r++) {
      const row = rows[r];
      const rawNgay = colMap.ngay !== undefined ? row[colMap.ngay] : null;
      const rawThu = colMap.thu !== undefined ? row[colMap.thu] : null;
      const ngay = parseFlexibleDate(rawNgay, fallbackMonday, rawThu);
      if (!ngay) continue;

      const monMan = cleanText(colMap.mon_man !== undefined ? row[colMap.mon_man] : null);
      const monPhu = cleanText(colMap.mon_phu !== undefined ? row[colMap.mon_phu] : null);
      const monCanh = cleanText(colMap.mon_canh !== undefined ? row[colMap.mon_canh] : null);
      const monXao = cleanText(colMap.mon_xao !== undefined ? row[colMap.mon_xao] : null);
      const ghiChu = cleanText(colMap.ghi_chu !== undefined ? row[colMap.ghi_chu] : null);
      const rawLoai = colMap.loai_bua !== undefined ? row[colMap.loai_bua] : null;
      const loaiBua = normalizeLoaiBua(rawLoai, ngay, monCanh, monXao);

      if (monMan || monPhu || monCanh || monXao || ghiChu) {
        items.push({
          ngay,
          loai_bua: loaiBua,
          mon_man: monMan,
          mon_phu: monPhu,
          mon_canh: loaiBua === 'mon_nuoc' ? null : monCanh,
          mon_xao: loaiBua === 'mon_nuoc' ? null : monXao,
          ghi_chu: ghiChu,
        });
      }
    }
  }

  return items;
}

async function recordAuditLog(req, noidung) {
  try {
    const user = req.user || req.session?.user || {};
    await LichSuThaoTac.create({
      loai: 'thuc_don',
      noidung,
      nguoi_thao_tac_id: user.id || req.session?.userId || null,
      nguoi_thao_tac_ten: user.fullname || user.username || 'Hệ thống',
      chuc_vu: user.role_display || user.role || 'N/A',
      created_at: new Date(),
    });
  } catch (err) {
    console.error('Audit log error (thuc_don):', err.message);
  }
}

/**
 * GET /api/thuc-don/excel-template?tuan=YYYY-MM-DD
 * Tải file Excel mẫu nhập thực đơn cho tuần đang chọn (Admin only).
 */
router.get('/api/thuc-don/excel-template', loginRequired, roleRequired('admin'), async (req, res) => {
  try {
    const vnToday = getVietnamTodayStr();
    const rawDate = isValidDateStr(req.query.tuan) ? req.query.tuan : vnToday;
    const mondayStr = getMondayOfWeekStr(rawDate);

    const wb = new ExcelJS.Workbook();
    wb.creator = 'QL Ban Tru - THPT Le Thi Hong Gam';
    const ws = wb.addWorksheet('ThucDonTuan', {
      views: [{ state: 'frozen', ySplit: 3 }],
    });

    // Tiêu đề
    ws.mergeCells('A1:H1');
    const titleCell = ws.getCell('A1');
    titleCell.value = `MẪU NHẬP THỰC ĐƠN BÁN TRÚ TUẦN (${fmtDMY(mondayStr)} – ${fmtDMY(addDaysStr(mondayStr, 4))})`;
    titleCell.font = { name: 'Arial', size: 13, bold: true, color: { argb: 'FF9A3412' } };
    titleCell.alignment = { vertical: 'middle', horizontal: 'center' };
    titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF7ED' } };
    ws.getRow(1).height = 28;

    ws.mergeCells('A2:H2');
    const noteCell = ws.getCell('A2');
    noteCell.value = 'Hướng dẫn: Cột "Loại bữa" nhập "Cơm" (4 món: Chính, Phụ, Canh, Xào) hoặc "Không cơm" (Thứ 5 ăn bún/bánh canh 1–2 món, nhập vào cột Món chính/Món 1 và Món phụ/Món 2).';
    noteCell.font = { name: 'Arial', size: 9, italic: true, color: { argb: 'FF475569' } };
    noteCell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
    ws.getRow(2).height = 22;

    const headers = [
      'Ngày (DD/MM/YYYY)',
      'Thứ',
      'Loại bữa',
      'Món chính / Món 1',
      'Món phụ / Món 2',
      'Món canh',
      'Món xào',
      'Ghi chú',
    ];
    const headerRow = ws.getRow(3);
    headerRow.values = headers;
    headerRow.height = 26;
    headerRow.eachCell((cell) => {
      cell.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEA580C' } };
      cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
      };
    });

    const sampleRows = [
      [fmtDMY(addDaysStr(mondayStr, 0)), 'Thứ Hai', 'Cơm', 'Thịt kho trứng cút', 'Chả cá chiên', 'Canh chua cá lóc', 'Cải thìa xào tỏi', ''],
      [fmtDMY(addDaysStr(mondayStr, 1)), 'Thứ Ba', 'Cơm', 'Gà chiên nước mắm', 'Trứng chiên thịt bằm', 'Canh bí đỏ thịt bằm', 'Đậu que xào cà rốt', ''],
      [fmtDMY(addDaysStr(mondayStr, 2)), 'Thứ Tư', 'Cơm', 'Cá basa kho tộ', 'Đậu hũ nhồi thịt', 'Canh cải ngọt', 'Bầu xào tỏi', ''],
      [fmtDMY(addDaysStr(mondayStr, 3)), 'Thứ Năm', 'Không cơm', 'Bún bò Huế', 'Bánh canh giò heo', '', '', 'Ngày đổi vị không ăn cơm'],
      [fmtDMY(addDaysStr(mondayStr, 4)), 'Thứ Sáu', 'Cơm', 'Sườn ram mặn', 'Xúc xích chiên', 'Canh rau ngót thịt bằm', 'Su su xào tỏi', ''],
    ];

    sampleRows.forEach((vals, idx) => {
      const r = ws.getRow(4 + idx);
      r.values = vals;
      r.height = 24;
      const isNoRice = idx === 3;
      r.eachCell({ includeEmpty: true }, (cell, colNumber) => {
        cell.font = { name: 'Arial', size: 10, bold: colNumber <= 3 };
        cell.alignment = {
          vertical: 'middle',
          horizontal: colNumber <= 3 ? 'center' : 'left',
          wrapText: true,
        };
        if (isNoRice) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF5F3FF' } };
        }
        cell.border = {
          top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
          bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
          left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
          right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
        };
      });
    });

    ws.columns = [
      { width: 18 },
      { width: 12 },
      { width: 14 },
      { width: 26 },
      { width: 26 },
      { width: 24 },
      { width: 24 },
      { width: 26 },
    ];

    const mondayDMY = String(mondayStr || '').split('-').length === 3
      ? String(mondayStr).split('-').reverse().join('-')
      : String(mondayStr || '').replace(/[^a-zA-Z0-9_-]/g, '_');
    const buf = await wb.xlsx.writeBuffer();
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="Mau_Thuc_Don_Ban_Tru_Tuan_${mondayDMY}.xlsx"`);
    return res.send(Buffer.from(buf));
  } catch (err) {
    console.error('GET /api/thuc-don/excel-template error:', err);
    return res.status(500).json({ ok: false, error: 'Lỗi tạo file Excel mẫu' });
  }
});

/**
 * GET /api/thuc-don/hom-nay
 * Trả thực đơn ngày hôm nay (hoặc ?ngay=YYYY-MM-DD).
 * - GV: chỉ hiển thị khi GV có phân công trực trong ngày đó.
 * - Admin / Quản lý / Kế toán / Học vụ: luôn xem được, kèm cờ has_duty_today.
 */
router.get('/api/thuc-don/hom-nay', loginRequired, async (req, res) => {
  try {
    const vnToday = getVietnamTodayStr();
    const targetNgay = isValidDateStr(req.query.ngay) ? req.query.ngay : vnToday;
    const mondayStr = getMondayOfWeekStr(targetNgay);
    const user = req.user;
    const isGiaoVien = user.role === 'giao_vien';

    let hasDutyToday = false;
    let hasDutyThisWeek = false;
    let dutyDatesThisWeek = [];

    if (isGiaoVien || user.role === 'hoc_vu') {
      const [dayCheck, weekCheck] = await Promise.all([
        checkTeacherDutyForDate(user, targetNgay),
        checkTeacherDutyForWeek(user, mondayStr),
      ]);
      hasDutyToday = dayCheck.hasDuty;
      hasDutyThisWeek = weekCheck.hasDutyInWeek;
      dutyDatesThisWeek = weekCheck.dutyDates;
    }

    if (isGiaoVien && !hasDutyToday) {
      return res.json({
        ok: true,
        ngay: targetNgay,
        tuan: mondayStr,
        can_view: false,
        has_duty_today: false,
        has_duty_this_week: hasDutyThisWeek,
        duty_dates_this_week: dutyDatesThisWeek,
        thuc_don: null,
        thuc_don_tuan: null,
      });
    }

    const [tdDay, tdWeek] = await Promise.all([
      ThucDon.findByPk(targetNgay),
      ThucDonTuan.findByPk(mondayStr),
    ]);

    return res.json({
      ok: true,
      ngay: targetNgay,
      tuan: mondayStr,
      can_view: true,
      can_edit: isAdminUser(user),
      has_duty_today: isGiaoVien || user.role === 'hoc_vu' ? hasDutyToday : true,
      has_duty_this_week: isGiaoVien || user.role === 'hoc_vu' ? hasDutyThisWeek : true,
      duty_dates_this_week: dutyDatesThisWeek,
      thuc_don: tdDay ? tdDay.toJSON() : null,
      thuc_don_tuan: tdWeek ? tdWeek.toJSON() : null,
    });
  } catch (err) {
    console.error('GET /api/thuc-don/hom-nay error:', err);
    return res.status(500).json({ ok: false, error: 'Lỗi tải thực đơn hôm nay' });
  }
});

/**
 * GET /api/thuc-don/tuan?tuan=YYYY-MM-DD
 * Trả thực đơn cả tuần (T2–T6) + ảnh/ghi chú tuần.
 * - GV: chỉ hiển thị nếu GV có ít nhất 1 ca phân công trực trong tuần đó.
 * - Admin / Quản lý / Kế toán / Học vụ: xem toàn bộ tuần; chỉ Admin có can_edit = true.
 */
router.get('/api/thuc-don/tuan', loginRequired, async (req, res) => {
  try {
    const vnToday = getVietnamTodayStr();
    const rawDate = isValidDateStr(req.query.tuan) ? req.query.tuan : vnToday;
    const mondayStr = getMondayOfWeekStr(rawDate);
    const fridayStr = addDaysStr(mondayStr, 4);
    const user = req.user;
    const isGiaoVien = user.role === 'giao_vien';
    const canEdit = isAdminUser(user);

    const cauHinhTuan = await CauHinhTuan.findByPk(mondayStr);
    const showT6 = Boolean(cauHinhTuan?.show_t6);

    let hasDutyInWeek = true;
    let dutyDates = [];
    let dutiesByDate = {};

    if (isGiaoVien || user.role === 'hoc_vu') {
      const weekDuty = await checkTeacherDutyForWeek(user, mondayStr);
      hasDutyInWeek = weekDuty.hasDutyInWeek;
      dutyDates = weekDuty.dutyDates;
      dutiesByDate = weekDuty.dutiesByDate;
    }

    if (isGiaoVien && !hasDutyInWeek) {
      const nearestDutyWeek = await findNearestDutyWeek(user, vnToday);
      return res.json({
        ok: true,
        tuan: mondayStr,
        den_ngay: fridayStr,
        today: vnToday,
        show_t6: showT6,
        can_edit: false,
        can_view_week: false,
        has_duty_in_week: false,
        duty_dates: [],
        nearest_duty_week: nearestDutyWeek,
        week_menu: null,
        days: [],
      });
    }

    const [dailyRows, weekRow, cauHinh] = await Promise.all([
      ThucDon.findAll({
        where: { ngay: { [Op.between]: [mondayStr, fridayStr] } },
        order: [['ngay', 'ASC']],
      }),
      ThucDonTuan.findByPk(mondayStr),
      CauHinhHeThong.findByPk(1),
    ]);
    const schoolInfo = resolveSchoolInfoForDate(cauHinh, fridayStr);

    const rowMap = {};
    dailyRows.forEach((r) => {
      const plain = r.toJSON();
      rowMap[plain.ngay] = plain;
    });

    const days = Array.from({ length: 5 }, (_, idx) => {
      const ngay = addDaysStr(mondayStr, idx);
      const menu = rowMap[ngay] || null;
      const shifts = dutiesByDate[ngay] || [];
      return {
        ngay,
        thu_index: idx, // 0=T2 .. 3=T5 .. 4=T6
        thu_label: THU_LABELS[idx],
        is_today: ngay === vnToday,
        default_loai_bua: idx === 3 ? 'mon_nuoc' : 'com',
        has_duty: shifts.length > 0,
        duty_shifts: shifts,
        menu,
        has_content: hasMenuContent(menu),
      };
    });

    return res.json({
      ok: true,
      tuan: mondayStr,
      den_ngay: fridayStr,
      today: vnToday,
      show_t6: showT6,
      can_edit: canEdit,
      can_view_week: true,
      has_duty_in_week: hasDutyInWeek,
      duty_dates: dutyDates,
      nearest_duty_week: null,
      week_menu: weekRow ? weekRow.toJSON() : null,
      school_info: schoolInfo,
      days,
    });
  } catch (err) {
    console.error('GET /api/thuc-don/tuan error:', err);
    return res.status(500).json({ ok: false, error: 'Lỗi tải thực đơn tuần' });
  }
});

/**
 * POST /api/thuc-don/ngay/save
 * Thêm hoặc cập nhật thực đơn 1 ngày (hỗ trợ cả JSON và multipart/form-data có ảnh).
 * Chỉ Admin / Super Admin.
 */
router.post(
  '/api/thuc-don/ngay/save',
  loginRequired,
  roleRequired('admin'),
  optionalImageUpload,
  async (req, res) => {
    try {
      const { ngay, loai_bua, mon_man, mon_phu, mon_xao, mon_canh, ghi_chu, remove_image } = req.body || {};
      if (!isValidDateStr(ngay)) {
        return res.status(400).json({ ok: false, error: 'Ngày thực đơn không hợp lệ (định dạng YYYY-MM-DD)' });
      }

      const existing = await ThucDon.findByPk(ngay);
      const shouldRemoveImg = remove_image === true || remove_image === 'true' || remove_image === '1';

      let hinhAnh = existing?.hinh_anh || null;
      if (req.file && req.file.buffer) {
        hinhAnh = await compressImageToDataUri(req.file.buffer, 1400, 82);
      } else if (shouldRemoveImg) {
        hinhAnh = null;
      }

      const loaiBua = normalizeLoaiBua(loai_bua, ngay, mon_canh, mon_xao);

      const payload = {
        ngay,
        loai_bua: loaiBua,
        mon_man: cleanText(mon_man),
        mon_phu: cleanText(mon_phu),
        mon_canh: loaiBua === 'mon_nuoc' ? null : cleanText(mon_canh),
        mon_xao: loaiBua === 'mon_nuoc' ? null : cleanText(mon_xao),
        trang_mieng: null,
        ghi_chu: cleanText(ghi_chu),
        hinh_anh: hinhAnh,
        nguoi_cap_nhat_id: req.user?.id || null,
        nguoi_cap_nhat_ten: req.user?.fullname || req.user?.username || 'Admin',
        updated_at: new Date(),
      };

      if (!hasMenuContent(payload)) {
        return res.status(400).json({
          ok: false,
          error: 'Vui lòng nhập ít nhất một món ăn, ghi chú hoặc đính kèm hình ảnh thực đơn.',
        });
      }

      if (existing) {
        await existing.update(payload);
      } else {
        await ThucDon.create({
          ...payload,
          created_at: new Date(),
        });
      }

      const saved = await ThucDon.findByPk(ngay);
      await recordAuditLog(req, `${existing ? 'Cập nhật' : 'Thêm'} thực đơn ngày ${ngay}`);

      return res.json({
        ok: true,
        message: `Đã lưu thực đơn ngày ${ngay}`,
        thuc_don: saved.toJSON(),
      });
    } catch (err) {
      console.error('POST /api/thuc-don/ngay/save error:', err);
      return res.status(500).json({ ok: false, error: err.message || 'Lỗi lưu thực đơn ngày' });
    }
  }
);

/**
 * POST /api/thuc-don/ngay/delete
 * Xóa thực đơn của 1 ngày. Chỉ Admin / Super Admin.
 */
router.post('/api/thuc-don/ngay/delete', loginRequired, roleRequired('admin'), async (req, res) => {
  try {
    const { ngay } = req.body || {};
    if (!isValidDateStr(ngay)) {
      return res.status(400).json({ ok: false, error: 'Ngày thực đơn không hợp lệ' });
    }

    const deleted = await ThucDon.destroy({ where: { ngay } });
    if (!deleted) {
      return res.status(404).json({ ok: false, error: 'Không tìm thấy thực đơn của ngày này' });
    }

    await recordAuditLog(req, `Xóa thực đơn ngày ${ngay}`);
    return res.json({ ok: true, message: `Đã xóa thực đơn ngày ${ngay}` });
  } catch (err) {
    console.error('POST /api/thuc-don/ngay/delete error:', err);
    return res.status(500).json({ ok: false, error: 'Lỗi xóa thực đơn' });
  }
});

/**
 * POST /api/thuc-don/tuan/save-bulk
 * Lưu nhanh thực đơn nhiều ngày (T2–T6) cùng tiêu đề/ghi chú tuần trong 1 lần bấm.
 * Chỉ Admin / Super Admin.
 */
router.post('/api/thuc-don/tuan/save-bulk', loginRequired, roleRequired('admin'), async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const { tuan, tieu_de, ghi_chu, days } = req.body || {};
    if (!Array.isArray(days) || days.length === 0) {
      await t.rollback();
      return res.status(400).json({ ok: false, error: 'Danh sách ngày thực đơn không hợp lệ' });
    }

    const updaterId = req.user?.id || null;
    const updaterName = req.user?.fullname || req.user?.username || 'Admin';
    const now = new Date();
    let savedCount = 0;

    for (const item of days) {
      if (!item || !isValidDateStr(item.ngay)) continue;

      const existing = await ThucDon.findByPk(item.ngay, { transaction: t });
      const loaiBua = normalizeLoaiBua(item.loai_bua, item.ngay, item.mon_canh, item.mon_xao);
      const fields = {
        loai_bua: loaiBua,
        mon_man: cleanText(item.mon_man),
        mon_phu: cleanText(item.mon_phu),
        mon_canh: loaiBua === 'mon_nuoc' ? null : cleanText(item.mon_canh),
        mon_xao: loaiBua === 'mon_nuoc' ? null : cleanText(item.mon_xao),
        trang_mieng: null,
        ghi_chu: cleanText(item.ghi_chu),
      };
      const hasAnyText = Boolean(
        fields.mon_man || fields.mon_phu || fields.mon_canh || fields.mon_xao || fields.ghi_chu
      );

      if (hasAnyText) {
        if (existing) {
          await existing.update(
            {
              ...fields,
              nguoi_cap_nhat_id: updaterId,
              nguoi_cap_nhat_ten: updaterName,
              updated_at: now,
            },
            { transaction: t }
          );
        } else {
          await ThucDon.create(
            {
              ngay: item.ngay,
              ...fields,
              hinh_anh: null,
              nguoi_cap_nhat_id: updaterId,
              nguoi_cap_nhat_ten: updaterName,
              created_at: now,
              updated_at: now,
            },
            { transaction: t }
          );
        }
        savedCount++;
      } else if (existing) {
        if (existing.hinh_anh) {
          await existing.update(
            {
              ...fields,
              nguoi_cap_nhat_id: updaterId,
              nguoi_cap_nhat_ten: updaterName,
              updated_at: now,
            },
            { transaction: t }
          );
        } else {
          await existing.destroy({ transaction: t });
        }
      }
    }

    if (isValidDateStr(tuan) && (tieu_de !== undefined || ghi_chu !== undefined)) {
      const mondayStr = getMondayOfWeekStr(tuan);
      const existingWeek = await ThucDonTuan.findByPk(mondayStr, { transaction: t });
      const cleanTitle = tieu_de !== undefined ? cleanText(tieu_de) : existingWeek?.tieu_de || null;
      const cleanNote = ghi_chu !== undefined ? cleanText(ghi_chu) : existingWeek?.ghi_chu || null;

      if (cleanTitle || cleanNote || existingWeek?.hinh_anh) {
        if (existingWeek) {
          await existingWeek.update(
            {
              tieu_de: cleanTitle,
              ghi_chu: cleanNote,
              nguoi_cap_nhat_id: updaterId,
              nguoi_cap_nhat_ten: updaterName,
              updated_at: now,
            },
            { transaction: t }
          );
        } else {
          await ThucDonTuan.create(
            {
              tuan: mondayStr,
              tieu_de: cleanTitle,
              ghi_chu: cleanNote,
              hinh_anh: null,
              nguoi_cap_nhat_id: updaterId,
              nguoi_cap_nhat_ten: updaterName,
              created_at: now,
              updated_at: now,
            },
            { transaction: t }
          );
        }
      } else if (existingWeek) {
        await existingWeek.destroy({ transaction: t });
      }
    }

    await t.commit();
    await recordAuditLog(req, `Cập nhật thực đơn tuần ${tuan || ''} (${savedCount} ngày có món)`);

    return res.json({
      ok: true,
      message: `Đã lưu thực đơn tuần thành công (${savedCount} ngày)`,
      saved_count: savedCount,
    });
  } catch (err) {
    await t.rollback();
    console.error('POST /api/thuc-don/tuan/save-bulk error:', err);
    return res.status(500).json({ ok: false, error: err.message || 'Lỗi lưu thực đơn cả tuần' });
  }
});

/**
 * POST /api/thuc-don/import-excel
 * Import thực đơn từ Excel (nhận JSON `items` sau khi xem trước ở FE, hoặc nhận trực tiếp multipart file `.xlsx`).
 * Chỉ Admin / Super Admin.
 */
router.post(
  '/api/thuc-don/import-excel',
  loginRequired,
  roleRequired('admin'),
  optionalExcelUpload,
  async (req, res) => {
    const t = await sequelize.transaction();
    try {
      const body = req.body || {};
      const overwrite = body.overwrite === undefined ? true : (body.overwrite === true || body.overwrite === 'true' || body.overwrite === '1');
      const fallbackMonday = isValidDateStr(body.tuan) ? getMondayOfWeekStr(body.tuan) : getMondayOfWeekStr(getVietnamTodayStr());

      let items = [];
      if (req.file && req.file.buffer) {
        items = await parseExcelBufferToItems(req.file.buffer, fallbackMonday);
      } else if (Array.isArray(body.items)) {
        items = body.items;
      }

      if (!Array.isArray(items) || items.length === 0) {
        await t.rollback();
        return res.status(400).json({
          ok: false,
          error: 'Không tìm thấy dòng thực đơn hợp lệ nào để import. Vui lòng kiểm tra lại định dạng file Excel.',
        });
      }

      const updaterId = req.user?.id || null;
      const updaterName = req.user?.fullname || req.user?.username || 'Admin';
      const now = new Date();

      // Gộp các dòng trùng ngày (dòng sau ưu tiên)
      const dedupMap = new Map();
      for (const raw of items) {
        if (!raw) continue;
        const ngay = parseFlexibleDate(raw.ngay, fallbackMonday, raw.thu);
        if (!ngay) continue;

        const loaiBua = normalizeLoaiBua(raw.loai_bua, ngay, raw.mon_canh, raw.mon_xao);
        const entry = {
          ngay,
          loai_bua: loaiBua,
          mon_man: cleanText(raw.mon_man),
          mon_phu: cleanText(raw.mon_phu),
          mon_canh: loaiBua === 'mon_nuoc' ? null : cleanText(raw.mon_canh),
          mon_xao: loaiBua === 'mon_nuoc' ? null : cleanText(raw.mon_xao),
          trang_mieng: null,
          ghi_chu: cleanText(raw.ghi_chu),
        };
        if (entry.mon_man || entry.mon_phu || entry.mon_canh || entry.mon_xao || entry.ghi_chu) {
          dedupMap.set(ngay, entry);
        }
      }

      if (dedupMap.size === 0) {
        await t.rollback();
        return res.status(400).json({ ok: false, error: 'Các dòng trong file Excel đều trống hoặc sai định dạng ngày.' });
      }

      let importedCount = 0;
      let skippedCount = 0;
      const weeksSet = new Set();

      for (const [ngay, entry] of dedupMap.entries()) {
        weeksSet.add(getMondayOfWeekStr(ngay));
        const existing = await ThucDon.findByPk(ngay, { transaction: t });

        if (existing && !overwrite) {
          skippedCount++;
          continue;
        }

        if (existing) {
          await existing.update(
            {
              ...entry,
              nguoi_cap_nhat_id: updaterId,
              nguoi_cap_nhat_ten: updaterName,
              updated_at: now,
            },
            { transaction: t }
          );
        } else {
          await ThucDon.create(
            {
              ...entry,
              hinh_anh: null,
              nguoi_cap_nhat_id: updaterId,
              nguoi_cap_nhat_ten: updaterName,
              created_at: now,
              updated_at: now,
            },
            { transaction: t }
          );
        }
        importedCount++;
      }

      await t.commit();
      const weeksAffected = Array.from(weeksSet).sort();
      await recordAuditLog(req, `Import Excel thực đơn (${importedCount} ngày, bỏ qua ${skippedCount} ngày)`);

      return res.json({
        ok: true,
        imported_count: importedCount,
        skipped_count: skippedCount,
        weeks_affected: weeksAffected,
        message: skippedCount > 0
          ? `Đã import thực đơn ${importedCount} ngày (bỏ qua ${skippedCount} ngày đã có sẵn).`
          : `Đã import thực đơn thành công cho ${importedCount} ngày!`,
      });
    } catch (err) {
      await t.rollback();
      console.error('POST /api/thuc-don/import-excel error:', err);
      return res.status(500).json({ ok: false, error: err.message || 'Lỗi import thực đơn từ Excel' });
    }
  }
);

/**
 * POST /api/thuc-don/tuan/upload-image
 * Cập nhật ảnh thực đơn chung cả tuần + tiêu đề + ghi chú tuần.
 * Chỉ Admin / Super Admin.
 */
router.post(
  '/api/thuc-don/tuan/upload-image',
  loginRequired,
  roleRequired('admin'),
  optionalImageUpload,
  async (req, res) => {
    try {
      const { tuan, tieu_de, ghi_chu, remove_image } = req.body || {};
      if (!isValidDateStr(tuan)) {
        return res.status(400).json({ ok: false, error: 'Ngày đầu tuần không hợp lệ (YYYY-MM-DD)' });
      }
      const mondayStr = getMondayOfWeekStr(tuan);
      const existing = await ThucDonTuan.findByPk(mondayStr);
      const shouldRemoveImg = remove_image === true || remove_image === 'true' || remove_image === '1';

      let hinhAnh = existing?.hinh_anh || null;
      if (req.file && req.file.buffer) {
        hinhAnh = await compressImageToDataUri(req.file.buffer, 1600, 84);
      } else if (shouldRemoveImg) {
        hinhAnh = null;
      }

      const cleanTitle = tieu_de !== undefined ? cleanText(tieu_de) : existing?.tieu_de || null;
      const cleanNote = ghi_chu !== undefined ? cleanText(ghi_chu) : existing?.ghi_chu || null;

      if (!hinhAnh && !cleanTitle && !cleanNote) {
        if (existing) {
          await existing.destroy();
          await recordAuditLog(req, `Xóa ảnh/thông tin thực đơn tuần ${mondayStr}`);
        }
        return res.json({ ok: true, message: 'Đã xóa thông tin ảnh thực đơn tuần', week_menu: null });
      }

      const payload = {
        tuan: mondayStr,
        tieu_de: cleanTitle,
        ghi_chu: cleanNote,
        hinh_anh: hinhAnh,
        nguoi_cap_nhat_id: req.user?.id || null,
        nguoi_cap_nhat_ten: req.user?.fullname || req.user?.username || 'Admin',
        updated_at: new Date(),
      };

      if (existing) {
        await existing.update(payload);
      } else {
        await ThucDonTuan.create({ ...payload, created_at: new Date() });
      }

      const saved = await ThucDonTuan.findByPk(mondayStr);
      await recordAuditLog(req, `Cập nhật ảnh/thông tin thực đơn tuần ${mondayStr}`);

      return res.json({
        ok: true,
        message: 'Đã lưu thông tin & ảnh thực đơn tuần',
        week_menu: saved.toJSON(),
      });
    } catch (err) {
      console.error('POST /api/thuc-don/tuan/upload-image error:', err);
      return res.status(500).json({ ok: false, error: err.message || 'Lỗi tải ảnh thực đơn tuần' });
    }
  }
);

/**
 * POST /api/thuc-don/tuan/copy-prev
 * Sao chép thực đơn từ tuần trước sang tuần đang chọn.
 * Chỉ Admin / Super Admin.
 */
router.post('/api/thuc-don/tuan/copy-prev', loginRequired, roleRequired('admin'), async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const { tuan, overwrite = false } = req.body || {};
    if (!isValidDateStr(tuan)) {
      await t.rollback();
      return res.status(400).json({ ok: false, error: 'Ngày đầu tuần không hợp lệ' });
    }

    const targetMonday = getMondayOfWeekStr(tuan);
    const prevMonday = addDaysStr(targetMonday, -7);
    const prevFriday = addDaysStr(prevMonday, 4);

    const prevDays = await ThucDon.findAll({
      where: { ngay: { [Op.between]: [prevMonday, prevFriday] } },
      transaction: t,
    });
    const prevWeek = await ThucDonTuan.findByPk(prevMonday, { transaction: t });

    if (prevDays.length === 0 && !prevWeek) {
      await t.rollback();
      return res.status(404).json({ ok: false, error: 'Tuần trước chưa có dữ liệu thực đơn để sao chép.' });
    }

    const updaterId = req.user?.id || null;
    const updaterName = req.user?.fullname || req.user?.username || 'Admin';
    const now = new Date();
    let copiedCount = 0;

    for (const prev of prevDays) {
      const targetNgay = addDaysStr(prev.ngay, 7);
      const existing = await ThucDon.findByPk(targetNgay, { transaction: t });
      if (existing && !overwrite) continue;

      const data = {
        ngay: targetNgay,
        loai_bua: prev.loai_bua || 'com',
        mon_man: prev.mon_man,
        mon_phu: prev.mon_phu,
        mon_canh: prev.mon_canh,
        mon_xao: prev.mon_xao,
        trang_mieng: null,
        ghi_chu: prev.ghi_chu,
        hinh_anh: prev.hinh_anh,
        nguoi_cap_nhat_id: updaterId,
        nguoi_cap_nhat_ten: updaterName,
        updated_at: now,
      };

      if (existing) {
        await existing.update(data, { transaction: t });
      } else {
        await ThucDon.create({ ...data, created_at: now }, { transaction: t });
      }
      copiedCount++;
    }

    if (prevWeek) {
      const existingWeek = await ThucDonTuan.findByPk(targetMonday, { transaction: t });
      if (!existingWeek || overwrite) {
        const wData = {
          tuan: targetMonday,
          tieu_de: prevWeek.tieu_de,
          ghi_chu: prevWeek.ghi_chu,
          hinh_anh: prevWeek.hinh_anh,
          nguoi_cap_nhat_id: updaterId,
          nguoi_cap_nhat_ten: updaterName,
          updated_at: now,
        };
        if (existingWeek) {
          await existingWeek.update(wData, { transaction: t });
        } else {
          await ThucDonTuan.create({ ...wData, created_at: now }, { transaction: t });
        }
      }
    }

    await t.commit();
    await recordAuditLog(req, `Sao chép thực đơn từ tuần ${prevMonday} sang tuần ${targetMonday} (${copiedCount} ngày)`);

    return res.json({
      ok: true,
      message: copiedCount > 0
        ? `Đã sao chép thực đơn ${copiedCount} ngày từ tuần trước!`
        : 'Các ngày tuần này đều đã có thực đơn (chọn ghi đè nếu muốn thay thế).',
      copied_count: copiedCount,
    });
  } catch (err) {
    await t.rollback();
    console.error('POST /api/thuc-don/tuan/copy-prev error:', err);
    return res.status(500).json({ ok: false, error: 'Lỗi sao chép thực đơn từ tuần trước' });
  }
});

module.exports = router;
