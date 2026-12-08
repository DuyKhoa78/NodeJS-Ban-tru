const express = require('express');
const router = express.Router();
const fs = require('fs');
const path = require('path');
const { Op } = require('sequelize');
const NodeCache = require('node-cache');
const { HocSinh, GiaoVien, StaffUser, DiemDanhHS, CauHinhHeThong, PhanCongTrucGV, CauHinhTuan, CauHinhNgay } = require('../models');
const { loginRequired, attachUser, roleRequired } = require('../middleware/auth');
const { resolveSchoolInfoForDate } = require('../utils/schoolInfo');

// ── Cache nhẹ cho dữ liệu ít thay đổi (dashboard: 3 phút, cauhinh: 1 giờ) ──
const dashboardCache = new NodeCache({ stdTTL: 180, checkperiod: 60 });
const coreCache = new NodeCache({ stdTTL: 3600, checkperiod: 300 });

// Áp dụng middleware cho toàn bộ route này
router.use(attachUser);

/** GET /api/health - kiểm tra backend còn sống, dùng cho UptimeRobot */
router.get('/api/health', (req, res) => {
    res.set('Cache-Control', 'no-store');
    return res.json({ ok: true, ts: Date.now() });
});

/**
 * GET /api/the-ban-tru/danh-sach
 * Trả danh sách toàn bộ học sinh để in thẻ bán trú
 * Hỗ trợ lọc theo lop hoặc khoi (ví dụ: ?lop=10A1 hoặc ?khoi=10)
 */
router.get('/api/the-ban-tru/danh-sach', loginRequired, roleRequired('admin', 'hoc_vu', 'giao_vien'), async (req, res) => {
    try {
        const { lop, khoi, id } = req.query;
        const where = { dang_hoc: true };
        if (id) {
            let cleanId = id;
            if (String(id).startsWith('26') && String(id).length === 5) {
                cleanId = parseInt(String(id).slice(2), 10);
            }
            where.id = cleanId;
        } else if (lop && lop !== 'all') {
            where.lop = lop;
        } else if (khoi && khoi !== 'all') {
            where.lop = { [Op.like]: `${khoi}%` };
        }

        const list = await HocSinh.findAll({
            where,
            attributes: ['id', 'ho_ten', 'gioi_tinh', 'lop', 'ma_phong_an_id', 'ma_phong_ngu_id'],
            order: [['id', 'ASC']],
        });

        const classes = await HocSinh.findAll({
            attributes: ['lop'],
            where: { dang_hoc: true },
            group: ['lop'],
            order: [['lop', 'ASC']],
        });

        const [ch] = await CauHinhHeThong.findOrCreate({
            where: { id: 1 },
            defaults: { nam_hoc: '2026-2027', nguoi_phu_trach: 'Vũ Quốc Phong', ten_truong: 'LÊ THỊ HỒNG GẤM' },
        });

        const avatarsDir = path.resolve(__dirname, '../../uploads/avatars');

        return res.json({
            ok: true,
            nam_hoc: ch.nam_hoc || '2026-2027',
            total: list.length,
            classes: classes.map((c) => c.lop),
            students: list.map((h) => {
                const fileRaw = `${h.id}.jpg`;
                const fileCard = `26${String(h.id).padStart(3, '0')}.jpg`;
                const hasRaw = fs.existsSync(path.join(avatarsDir, fileRaw));
                const hasCard = !hasRaw && fs.existsSync(path.join(avatarsDir, fileCard));
                const avatarUrl = hasRaw ? `/uploads/avatars/${fileRaw}` : (hasCard ? `/uploads/avatars/${fileCard}` : null);
                return {
                    id: `26${String(h.id).padStart(3, '0')}`,
                    raw_id: h.id,
                    name: (h.ho_ten || '').trim().toUpperCase(),
                    lop: (h.lop || '').trim(),
                    gt: h.gioi_tinh, // 0 = Nam, 1 = Nữ
                    an: h.ma_phong_an_id || 'Chưa xếp',
                    ngu: h.ma_phong_ngu_id || 'Chưa xếp',
                    avatar_url: avatarUrl,
                    photo: avatarUrl || '/user.jpg',
                };
            }),
        });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err.message });
    }
});

const SPECIAL_TEACHER_POSITIONS = {
    'vu quoc phong': 'Hiệu trưởng',
    'huynh duc vinh': 'Phó Hiệu trưởng',
    'tran thi hong cam': 'Phụ trách kế toán',
    'mai quynh chau': 'Nhân viên Y tế',
    'pham thi thanh ha': 'Học vụ',
    'dang thi yen': 'Học vụ',
    'dao thi cam hanh': 'Giám thị',
    'tran ba lam': 'Giám thị',
    'tran nhat tan': 'Thiết bị',
    'nguyen ngoc cam': 'Bảo vệ',
    'tran nhat thien thanh': 'Nhân viên',
    'nguyen thi nhung': 'Nhân viên',
    'dinh thi tuyet lan': 'Nhân viên',
};

function normalizeTeacherText(s) {
    return String(s || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/đ/g, 'd')
        .replace(/Đ/g, 'D')
        .toLowerCase()
        .trim();
}

function buildTeacherCardPayload(g, staff, avatarsDir) {
    const normName = normalizeTeacherText(g.ho_ten);
    let chucVu = SPECIAL_TEACHER_POSITIONS[normName];
    if (!chucVu) {
        const rawPos = (staff?.position || '').trim();
        if (rawPos && !['admin', 'gv', 'giao vien', 'giáo viên'].includes(rawPos.toLowerCase())) {
            chucVu = rawPos;
        } else {
            chucVu = 'Giáo viên';
        }
    }
    const fileGv = `gv_${g.id}.jpg`;
    const fileGvPath = path.join(avatarsDir, fileGv);
    const hasAvatar = fs.existsSync(fileGvPath);
    const avatarUrl = hasAvatar ? `/uploads/avatars/${fileGv}?v=${Math.floor(fs.statSync(fileGvPath).mtimeMs)}` : null;
    const maGv = `GV${String(g.id).padStart(3, '0')}`;

    return {
        id: maGv,
        raw_id: g.id,
        name: (g.ho_ten || '').trim().toUpperCase(),
        ho_ten: (g.ho_ten || '').trim(),
        chuc_vu: chucVu,
        gt: g.gioi_tinh, // 0 = Nam, 1 = Nữ
        nhiem_vu: g.nhiem_vu, // 0 = Điểm danh, 1 = Hỗ trợ
        nhiem_vu_label: g.nhiem_vu === 0 ? 'Điểm danh' : 'Hỗ trợ',
        so_dien_thoai: g.so_dien_thoai || '',
        avatar_url: avatarUrl,
    };
}

/**
 * GET /api/the-ban-tru/giao-vien
 * Trả danh sách toàn bộ Cán bộ / Giáo viên bán trú để in thẻ bán trú GV
 */
router.get('/api/the-ban-tru/giao-vien', loginRequired, roleRequired('admin', 'hoc_vu', 'giao_vien', 'ke_toan', 'quan_ly'), async (req, res) => {
    try {
        const [gvs, staffUsers, [ch]] = await Promise.all([
            GiaoVien.findAll({
                where: { dang_lam: true },
                attributes: ['id', 'ho_ten', 'gioi_tinh', 'so_dien_thoai', 'nhiem_vu', 'ma_bao_mat'],
                order: [['id', 'ASC']],
                raw: true,
            }),
            StaffUser.findAll({
                attributes: ['giao_vien_id', 'position', 'role'],
                raw: true,
            }),
            CauHinhHeThong.findOrCreate({
                where: { id: 1 },
                defaults: { nam_hoc: '2026-2027', nguoi_phu_trach: 'Vũ Quốc Phong', ten_truong: 'LÊ THỊ HỒNG GẤM' },
            }),
        ]);

        const staffByGvId = new Map();
        for (const u of staffUsers) {
            if (u.giao_vien_id) staffByGvId.set(Number(u.giao_vien_id), u);
        }

        const avatarsDir = path.resolve(__dirname, '../../uploads/avatars');
        const teachers = gvs.map((g) => buildTeacherCardPayload(g, staffByGvId.get(Number(g.id)), avatarsDir));

        return res.json({
            ok: true,
            nam_hoc: ch.nam_hoc || '2026-2027',
            total: teachers.length,
            teachers,
        });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err.message });
    }
});

/**
 * GET /api/the-ban-tru/cua-toi
 * Trả thẻ bán trú của chính tài khoản Giáo viên / Nhân viên đang đăng nhập
 */
router.get('/api/the-ban-tru/cua-toi', loginRequired, async (req, res) => {
    try {
        const staff = await StaffUser.findByPk(req.user.id, {
            attributes: ['id', 'fullname', 'position', 'role', 'giao_vien_id'],
            raw: true,
        });
        if (!staff) {
            return res.json({ ok: true, teacher: null });
        }

        const [[ch], allGvs] = await Promise.all([
            CauHinhHeThong.findOrCreate({
                where: { id: 1 },
                defaults: { nam_hoc: '2026-2027', nguoi_phu_trach: 'Vũ Quốc Phong', ten_truong: 'LÊ THỊ HỒNG GẤM' },
            }),
            GiaoVien.findAll({
                attributes: ['id', 'ho_ten', 'gioi_tinh', 'so_dien_thoai', 'nhiem_vu', 'ma_bao_mat', 'dang_lam'],
                raw: true,
            }),
        ]);

        let gv = null;
        if (staff.giao_vien_id) {
            gv = allGvs.find((g) => Number(g.id) === Number(staff.giao_vien_id)) || null;
        }
        if (!gv && staff.fullname) {
            const normFull = normalizeTeacherText(staff.fullname);
            gv = allGvs.find((g) => normalizeTeacherText(g.ho_ten) === normFull) || null;
        }

        if (!gv) {
            return res.json({ ok: true, nam_hoc: ch.nam_hoc || '2026-2027', teacher: null });
        }

        const avatarsDir = path.resolve(__dirname, '../../uploads/avatars');
        return res.json({
            ok: true,
            nam_hoc: ch.nam_hoc || '2026-2027',
            teacher: buildTeacherCardPayload(gv, staff, avatarsDir),
        });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err.message });
    }
});

/**
 * GET /api/dashboard/
 * Trả thống kê cho Dashboard
 */
router.get('/api/dashboard/', loginRequired, async (req, res) => {
    try {
        // Lấy ngày hôm nay theo giờ Việt Nam (tránh lệch múi giờ UTC)
        const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date());

        // Cache allHS 30 phút vì HS ít thay đổi trong ngày
        const HS_CACHE_KEY = 'dashboard_allHS';
        let allHS = coreCache.get(HS_CACHE_KEY);
        if (!allHS) {
            const rows = await HocSinh.findAll({
                where: { dang_hoc: true },
                attributes: ['id', 'ho_ten', 'gioi_tinh', 'lop', 'ma_phong_an_id', 'ma_phong_ngu_id'],
            });
            allHS = rows.map(r => r.toJSON());
            coreCache.set(HS_CACHE_KEY, allHS);
        }

        // Cache cấu hình 1 giờ
        let cauhinh = coreCache.get('cauhinh');
        if (!cauhinh) {
            const [ch] = await CauHinhHeThong.findOrCreate({
                where: { id: 1 },
                defaults: { nam_hoc: '2026-2027', nguoi_phu_trach: 'Vũ Quốc Phong', ten_truong: 'LÊ THỊ HỒNG GẤM' },
            });
            cauhinh = ch.toJSON();
            coreCache.set('cauhinh', cauhinh);
        }

        const total = allHS.length;
        const male = allHS.filter(h => h.gioi_tinh === 0).length;
        const female = allHS.filter(h => h.gioi_tinh === 1).length;
        const hsIds = allHS.map(h => h.id);

        // Điểm danh hôm nay – luôn fetch mới (real-time)
        const diemDanhToday = await DiemDanhHS.findAll({
            where: { ma_hs_id: { [Op.in]: hsIds }, ngay: today },
            attributes: ['ma_hs_id', 'diem_danh_an', 'diem_danh_ngu'],
        });

        // Kiểm tra xem hôm nay có lịch bán trú không
        let hasSchedule = false;
        const dateObj = new Date(today + 'T12:00:00');
        const dow = dateObj.getDay();
        if (dow !== 0 && dow !== 6) {
            if (dow === 5) {
                // Thứ 6: có lịch nếu cờ show_t6 = true VÀ đã có GV được phân công thực tế
                const d = new Date(today + 'T12:00:00');
                const day = d.getDay() || 7;
                d.setDate(d.getDate() - day + 1);
                const yyyy = d.getFullYear();
                const mm = String(d.getMonth() + 1).padStart(2, '0');
                const dd = String(d.getDate()).padStart(2, '0');
                const monStr = `${yyyy}-${mm}-${dd}`;

                const cauHinhTuan = await CauHinhTuan.findByPk(monStr);
                const showT6 = cauHinhTuan?.show_t6 ?? false;
                const pcCountT6 = await PhanCongTrucGV.count({ where: { ngay: today } });
                hasSchedule = showT6 && pcCountT6 > 0;
            } else {
                // T2-T5: học bán trú bình thường, kiểm tra phân công trực
                const pcCount = await PhanCongTrucGV.count({ where: { ngay: today } });
                hasSchedule = pcCount > 0;
            }
        }
        const cauhinhNgay = await CauHinhNgay.findByPk(today);
        if (cauhinhNgay && cauhinhNgay.is_nghi) {
            hasSchedule = false;
        }

        const ddMap = {};
        diemDanhToday.forEach(dd => { ddMap[dd.ma_hs_id] = dd; });

        let eating = 0, sleeping = 0, absent_eat = 0, absent_sleep = 0;
        let chua_dd_an = 0, chua_dd_ngu = 0;
        const list_vang_an = [];
        const list_vang_ngu = [];

        allHS.forEach(hs => {
            const dd = ddMap[hs.id];
            const has_an = dd && dd.diem_danh_an !== null;
            const has_ngu = dd && dd.diem_danh_ngu !== null;

            if (has_an) {
                if (dd.diem_danh_an === 1 || dd.diem_danh_an === 2) {
                    absent_eat++;
                    list_vang_an.push({ id: hs.id, ho_ten: hs.ho_ten, lop: hs.lop, type: dd.diem_danh_an });
                } else { eating++; }
            } else { chua_dd_an++; }

            if (has_ngu) {
                if (dd.diem_danh_ngu === 1 || dd.diem_danh_ngu === 2) {
                    absent_sleep++;
                    list_vang_ngu.push({ id: hs.id, ho_ten: hs.ho_ten, lop: hs.lop, type: dd.diem_danh_ngu });
                } else { sleeping++; }
            } else { chua_dd_ngu++; }
        });
        const absent = Math.max(absent_eat, absent_sleep);

        // Tính theo khối
        const khoiStats = {};
        ['10', '11', '12'].forEach(khoi => {
            const hsKhoi = allHS.filter(h => h.lop.startsWith(khoi));
            const totalK = hsKhoi.length;
            const maleK = hsKhoi.filter(h => h.gioi_tinh === 0).length;
            const femaleK = hsKhoi.filter(h => h.gioi_tinh === 1).length;
            let eatK = 0, sleepK = 0, phepK = 0, vangK = 0;
            hsKhoi.forEach(hs => {
                const dd = ddMap[hs.id];
                if (!(dd && (dd.diem_danh_an === 1 || dd.diem_danh_an === 2))) eatK++;
                if (!(dd && (dd.diem_danh_ngu === 1 || dd.diem_danh_ngu === 2))) sleepK++;
                if (dd) {
                    if (dd.diem_danh_an === 2 || dd.diem_danh_ngu === 2) phepK++;
                    if (dd.diem_danh_an === 1 || dd.diem_danh_ngu === 1) vangK++;
                }
            });
            khoiStats[khoi] = {
                total: totalK, male: maleK, female: femaleK,
                eating: eatK, sleeping: sleepK, phep: phepK, vang: vangK,
                eat_pct: totalK > 0 ? Math.round((eatK / totalK) * 100) : 0,
                sleep_pct: totalK > 0 ? Math.round((sleepK / totalK) * 100) : 0,
            };
        });

        const siDash = resolveSchoolInfoForDate(cauhinh, today);
        return res.json({
            ok: true,
            stat: {
                total, male, female,
                eating, sleeping, absent,
                absent_eat, absent_sleep,
                chua_dd_an, chua_dd_ngu,
                list_vang_an, list_vang_ngu,
                khoi: khoiStats,
            },
            nam_hoc: siDash.nam_hoc,
            nguoi_phu_trach: siDash.nguoi_ky,
            chuc_vu_ky: siDash.chuc_vu_ky_upper,
            ten_truong: siDash.ten_truong_upper,
            ngay_hom_nay: today,
            has_schedule: hasSchedule,
        });
    } catch (err) {
        console.error('Dashboard error:', err);
        return res.status(500).json({ ok: false, error: 'Lỗi tải dashboard' });
    }
});

module.exports = router;
