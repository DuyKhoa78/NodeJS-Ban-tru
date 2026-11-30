const { Op } = require('sequelize');
const { GiaoVien, PhanCongTrucGV, LichTrucCoDinh, sequelize } = require('../models');

/**
 * Lấy chuỗi ngày hôm nay (YYYY-MM-DD) theo múi giờ Việt Nam (UTC+7)
 */
function getVietnamTodayStr(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(now);
}

/**
 * Kiểm tra chuỗi ngày chuẩn YYYY-MM-DD
 */
function isValidDateStr(str) {
  return typeof str === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(str);
}

/**
 * Cộng/trừ ngày thuần lịch trên chuỗi YYYY-MM-DD (không bị lệch múi giờ)
 */
function addDaysStr(dateStr, days) {
  const base = isValidDateStr(dateStr) ? dateStr : getVietnamTodayStr();
  const [y, m, d] = base.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

/**
 * Lấy ngày Thứ 2 đầu tuần (YYYY-MM-DD) chứa dateStr
 */
function getMondayOfWeekStr(dateStr) {
  const base = isValidDateStr(dateStr) ? dateStr : getVietnamTodayStr();
  const [y, m, d] = base.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dow = dt.getUTCDay(); // 0=CN, 1=T2, ..., 6=T7
  const diff = dow === 0 ? -6 : 1 - dow;
  dt.setUTCDate(dt.getUTCDate() + diff);
  return dt.toISOString().slice(0, 10);
}

/**
 * Xác định thông tin giáo viên { gvId, gvName } liên kết với tài khoản user
 */
async function resolveTeacherInfoForUser(user) {
  if (!user) return { gvId: null, gvName: null };
  let gvId = user.giao_vien_id || null;
  let gvName = (user.fullname || user.username || '').trim() || null;

  if (gvId) {
    const gvObj = await GiaoVien.findByPk(gvId, { attributes: ['id', 'ho_ten'] });
    if (gvObj) {
      return { gvId: gvObj.id, gvName: gvObj.ho_ten };
    }
  }

  const cleanName = (user.fullname || user.username || '').trim();
  if (cleanName) {
    const gvObj = await GiaoVien.findOne({
      where: {
        [Op.or]: [
          { ho_ten: { [Op.iLike]: cleanName } },
          sequelize.where(sequelize.fn('LOWER', sequelize.col('ho_ten')), cleanName.toLowerCase()),
        ],
      },
      attributes: ['id', 'ho_ten'],
    });
    if (gvObj) {
      gvId = gvObj.id;
      gvName = gvObj.ho_ten;
    }
  }

  return { gvId, gvName };
}

/**
 * Điều kiện lọc các ca trực thực tế giáo viên đảm nhiệm:
 * - Được phân công trực thay (theo ma_gv_truc_thay_id hoặc ten_gv_truc_thay)
 * - HOẶC được phân công trực chính (ma_gv_id) và không có ai trực thay
 */
function buildActiveDutyWhere(gvId, gvName = null) {
  const orBranches = [];
  if (gvId) {
    orBranches.push({ ma_gv_truc_thay_id: gvId });
    orBranches.push({
      ma_gv_id: gvId,
      ma_gv_truc_thay_id: null,
      [Op.or]: [
        { ten_gv_truc_thay: null },
        { ten_gv_truc_thay: '' },
      ],
    });
  }
  if (gvName && typeof gvName === 'string' && gvName.trim()) {
    orBranches.push({ ten_gv_truc_thay: { [Op.iLike]: gvName.trim() } });
  }

  if (orBranches.length === 0) return null;
  return { [Op.or]: orBranches };
}

/**
 * Kiểm tra GV có phân công trực trong 1 ngày cụ thể không
 */
async function checkTeacherDutyForDate(user, targetNgay) {
  const { gvId, gvName } = await resolveTeacherInfoForUser(user);
  const activeWhere = buildActiveDutyWhere(gvId, gvName);
  if (!activeWhere) return { hasDuty: false, duties: [] };

  const duties = await PhanCongTrucGV.findAll({
    where: {
      ngay: targetNgay,
      [Op.and]: [activeWhere],
    },
    attributes: ['id', 'ngay', 'loai_truc', 'ma_phong_id', 'nhiem_vu'],
    order: [['loai_truc', 'ASC']],
  });

  return {
    hasDuty: duties.length > 0,
    duties: duties.map((d) => d.toJSON()),
  };
}

/**
 * Kiểm tra GV có phân công trực trong tuần (từ Thứ 2 đến Chủ Nhật) không
 */
async function checkTeacherDutyForWeek(user, mondayStr) {
  const { gvId, gvName } = await resolveTeacherInfoForUser(user);
  const activeWhere = buildActiveDutyWhere(gvId, gvName);
  if (!activeWhere) {
    return { hasDutyInWeek: false, dutyDates: [], dutiesByDate: {} };
  }

  const startStr = getMondayOfWeekStr(mondayStr);
  const endStr = addDaysStr(startStr, 6);

  const duties = await PhanCongTrucGV.findAll({
    where: {
      ngay: { [Op.between]: [startStr, endStr] },
      [Op.and]: [activeWhere],
    },
    attributes: ['id', 'ngay', 'loai_truc', 'ma_phong_id', 'nhiem_vu'],
    order: [['ngay', 'ASC'], ['loai_truc', 'ASC']],
  });

  const dutiesByDate = {};
  for (const d of duties) {
    const plain = d.toJSON();
    if (!dutiesByDate[plain.ngay]) dutiesByDate[plain.ngay] = [];
    dutiesByDate[plain.ngay].push(plain);
  }

  const dutyDates = Object.keys(dutiesByDate).sort();
  return {
    hasDutyInWeek: dutyDates.length > 0,
    dutyDates,
    dutiesByDate,
  };
}

/**
 * Tìm tuần gần nhất (ưu tiên tuần hiện tại hoặc tương lai, sau đó quá khứ gần nhất)
 * mà giáo viên có phân công trực
 */
async function findNearestDutyWeek(user, referenceDateStr = null) {
  const { gvId, gvName } = await resolveTeacherInfoForUser(user);
  const activeWhere = buildActiveDutyWhere(gvId, gvName);
  if (!activeWhere) return null;

  const refDate = isValidDateStr(referenceDateStr) ? referenceDateStr : getVietnamTodayStr();

  const upcoming = await PhanCongTrucGV.findOne({
    where: {
      ngay: { [Op.gte]: refDate },
      [Op.and]: [activeWhere],
    },
    attributes: ['ngay'],
    order: [['ngay', 'ASC']],
  });

  if (upcoming?.ngay) {
    return getMondayOfWeekStr(upcoming.ngay);
  }

  const recentPast = await PhanCongTrucGV.findOne({
    where: {
      ngay: { [Op.lt]: refDate },
      [Op.and]: [activeWhere],
    },
    attributes: ['ngay'],
    order: [['ngay', 'DESC']],
  });

  return recentPast?.ngay ? getMondayOfWeekStr(recentPast.ngay) : null;
}

/**
 * Kiểm tra tài khoản GV có phân công trực trong hệ thống (tuần hiện tại, sắp tới, đã phân công hoặc lịch cố định)
 * Dùng để quyết định hiển thị mục Thực đơn trên Sidebar cho tài khoản GV
 */
async function checkTeacherHasAnyDuty(user) {
  if (!user) return false;
  if (user.role !== 'giao_vien') return true;

  const { gvId, gvName } = await resolveTeacherInfoForUser(user);
  const activeWhere = buildActiveDutyWhere(gvId, gvName);
  if (!activeWhere) return false;

  const pcCount = await PhanCongTrucGV.count({
    where: { [Op.and]: [activeWhere] },
  });
  if (pcCount > 0) return true;

  if (gvId) {
    const fixedCount = await LichTrucCoDinh.count({
      where: { ma_gv_id: gvId },
    });
    if (fixedCount > 0) return true;
  }

  return false;
}

module.exports = {
  getVietnamTodayStr,
  isValidDateStr,
  addDaysStr,
  getMondayOfWeekStr,
  resolveTeacherInfoForUser,
  buildActiveDutyWhere,
  checkTeacherDutyForDate,
  checkTeacherDutyForWeek,
  findNearestDutyWeek,
  checkTeacherHasAnyDuty,
};
