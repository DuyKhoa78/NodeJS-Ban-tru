const NodeCache = require('node-cache');
const { buildSessionUser } = require('../utils/userSession');
const { verifyToken } = require('../utils/token');

// Cache thông tin user trong 5 phút để tránh query DB trên mọi request
const userAuthCache = new NodeCache({ stdTTL: 300, checkperiod: 60 });

/**
 * Xóa cache của user ngay lập tức (khi đăng xuất, đổi mật khẩu, đổi quyền, khóa tài khoản)
 */
function invalidateUserCache(userId) {
  if (userId) {
    userAuthCache.del(String(userId));
  }
}

function isApiRequest(req) {
  const fullPath = String(req.originalUrl || `${req.baseUrl || ''}${req.path || ''}`);
  return fullPath.startsWith('/api/');
}

/**
 * Middleware: Attach user vào req.user từ Token (Authorization header) hoặc Session
 */
async function attachUser(req, res, next) {
  // 1. Kiểm tra Token từ Header Authorization (Bearer <token>)
  const authHeader = req.headers.authorization || req.headers.Authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    const payload = verifyToken(token);
    if (payload && payload.userId) {
      const uid = typeof payload.userId === 'object' ? (payload.userId.userId || payload.userId.id) : payload.userId;
      if (!uid) return next();
      try {
        let sessionUser = userAuthCache.get(String(uid));
        if (!sessionUser) {
          const { StaffUser } = require('../models');
          const user = await StaffUser.findByPk(uid);
          if (user && user.is_active) {
            sessionUser = buildSessionUser(user);
            sessionUser.token_version = user.token_version ?? 0;
            userAuthCache.set(String(uid), sessionUser);
          }
        }
        if (sessionUser && sessionUser.is_active) {
          // Token bắt buộc phải có tokenVersion và khớp chính xác với token_version hiện tại của user
          if (payload.tokenVersion === undefined || payload.tokenVersion !== (sessionUser.token_version ?? 0)) {
            invalidateUserCache(uid);
            return res.status(401).json({ ok: false, error: 'Phiên làm việc đã hết hạn hoặc token đã bị thu hồi' });
          }
          req.user = sessionUser;
          req.userId = uid;
          if (req.session) {
            req.session.userId = uid;
            req.session.user = sessionUser;
          }
          return next();
        }
      } catch (err) {
        return next(err);
      }
    }
  }

  // 2. Fallback: Kiểm tra Session Cookie
  if (req.session && req.session.userId && !req.user) {
    try {
      const { StaffUser } = require('../models');
      const user = await StaffUser.findByPk(req.session.userId);
      if (user && user.is_active) {
        const sessionUser = buildSessionUser(user);
        req.user = sessionUser;
        req.userId = user.id;
        req.session.user = sessionUser;
      } else {
        req.session.destroy();
        if (isApiRequest(req)) {
          return res.status(401).json({ ok: false, error: 'Tài khoản không tồn tại' });
        }
        return res.redirect('/login/');
      }
    } catch (err) {
      return next(err);
    }
  } else if (req.session && req.session.user) {
    req.user = req.session.user;
    req.userId = req.session.userId;
  }
  next();
}

/**
 * Middleware: Yêu cầu đăng nhập
 * - API path → JSON 401
 * - Trang web → redirect /login/
 */
function loginRequired(req, res, next) {
  const isAuth = Boolean(req.user || req.userId || (req.session && req.session.userId));
  if (!isAuth) {
    if (isApiRequest(req)) {
      return res.status(401).json({ ok: false, error: 'Chưa đăng nhập' });
    }
    return res.redirect('/login/');
  }
  next();
}

/**
 * Middleware factory: Yêu cầu role cụ thể
 * @param  {...string} roles - danh sách roles được phép
 */
function roleRequired(...roles) {
  return (req, res, next) => {
    const user = req.user || req.session?.user;
    if (!user) {
      if (isApiRequest(req)) {
        return res.status(401).json({ ok: false, error: 'Chưa đăng nhập' });
      }
      return res.redirect('/login/');
    }
    if (user.is_superuser || roles.includes(user.role)) {
      return next();
    }
    if (isApiRequest(req)) {
      return res.status(403).json({ ok: false, error: 'Không có quyền thực hiện thao tác này' });
    }
    return res.redirect('/');
  };
}

/**
 * Middleware: Kiểm tra chế độ bảo trì hệ thống
 * Khi bật bảo trì, chặn mọi truy cập ngoại trừ tài khoản Admin / Superuser
 */
async function maintenanceCheck(req, res, next) {
  // Các endpoint luôn được phép đi qua
  const bypassPaths = [
    '/api/public/system-status/',
    '/api/auth/login',
    '/api/auth/logout',
    '/api/auth/me',
    '/login/',
    '/logout/',
    '/',
    '/health',
  ];

  if (bypassPaths.includes(req.path) || req.path.startsWith('/api/auth/') || req.path.startsWith('/api/webhook/')) {
    return next();
  }

  try {
    const { CauHinhHeThong } = require('../models');
    const heThong = await CauHinhHeThong.findByPk(1);
    if (heThong && heThong.bao_tri) {
      // Chỉ cho phép Super Admin (is_superuser: true hoặc role: super_admin) truy cập khi bảo trì
      const user = req.user || req.session?.user;
      if (user && (user.is_superuser === true || user.role === 'super_admin')) {
        return next();
      }

      // Trả về 503 cho API
      if (isApiRequest(req)) {
        return res.status(503).json({
          ok: false,
          maintenance: true,
          error: heThong.thong_bao_bao_tri || 'Hệ thống đang bảo trì vui lòng quay lại sau.',
          thoi_gian: heThong.thoi_gian_bao_tri || 'Dự kiến hoàn tất trong ít phút',
        });
      }
      return res.redirect('/maintenance');
    }
  } catch (err) {
    // Không chặn nếu lỗi truy vấn cấu hình
  }
  next();
}

module.exports = { loginRequired, attachUser, roleRequired, maintenanceCheck, invalidateUserCache };

