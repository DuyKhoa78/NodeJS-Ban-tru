/**
 * Quản lý ảnh đại diện mặc định cho giáo viên chưa có ảnh thẻ riêng
 */

const GV_AVATARS = ['/user.jpg'];

/**
 * Lấy khóa ngày hiện tại YYYY-MM-DD theo múi giờ Việt Nam (UTC+7)
 */
function getVietnamDateKey(d = new Date()) {
  const vnDate = new Date(d.getTime() + (7 * 60 + d.getTimezoneOffset()) * 60000);
  const y = vnDate.getFullYear();
  const m = String(vnDate.getMonth() + 1).padStart(2, '0');
  const day = String(vnDate.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Trả ảnh đại diện mặc định cho giáo viên chưa có ảnh thẻ
 */
function getDailyTeacherAvatar() {
  return '/user.jpg';
}

/**
 * Giữ nguyên ảnh đại diện thực tế của giáo viên (không ghi đè ngẫu nhiên hàng ngày)
 */
async function syncDailyTeacherAvatars() {
  return;
}

module.exports = {
  GV_AVATARS,
  getVietnamDateKey,
  getDailyTeacherAvatar,
  syncDailyTeacherAvatars,
};
