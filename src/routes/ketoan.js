const express = require('express');
const { Op } = require('sequelize');
const ExcelJS = require('exceljs');
const {
    sequelize,
    StaffUser,
    GiaoVien,
    PhanCongTrucGV,
    CauHinhGia,
    CauHinhHeThong,
    KeToanDanhMucKhoanChi,
    KeToanKyTongHop,
    KeToanNguoiNhan,
    KeToanChiTietKhoanChi,
    KeToanThanhToanChiTiet,
    KeToanLichSuThietLap,
    KyTrucGV,
    DiemDanhYTe,
} = require('../models');
const { loginRequired, roleRequired } = require('../middleware/auth');
const { checkAttendanceFinalizedForRange, getReportMaxAllowedDate } = require('../utils/attendanceCheck');
const {
    computeGsBanTruStats,
    isVuQuocPhongName,
    isHuynhDucVinhName,
} = require('../utils/gsBanTru');
const {
    computeYTeStats,
    isMaiQuynhChauName,
    isTranNhatTanName,
} = require('../utils/yTeAttendance');
const { syncKyTrucFromKeToan } = require('../utils/kySync');
const { isDirectCategory, resolveDirectInheritance } = require('../utils/directAllowance');

const router = express.Router();

// Helper kiểm tra quyền Quản trị viên cấp cao (Super Admin)
const isSuperAdminUser = (req) => {
    const u = req.user || req.session?.user;
    if (!u) return false;
    return Boolean(u.is_superuser === true || u.role === 'super_admin');
};

// Middleware: Chỉ Super Admin và Kế toán mới được phép xem & thao tác Tổng hợp thống kê chi trả
const requireSuperAdminOrKeToan = (req, res, next) => {
    const u = req.user || req.session?.user;
    if (!u) {
        return res.status(401).json({ ok: false, error: 'Chưa đăng nhập' });
    }
    if (u.is_superuser === true || u.role === 'super_admin' || u.role === 'ke_toan') {
        return next();
    }
    return res.status(403).json({
        ok: false,
        error: 'Chỉ Super Admin và Kế toán mới có quyền truy cập mục Tổng hợp thống kê chi trả',
    });
};

const ketoanViewOrAdmin = [loginRequired, requireSuperAdminOrKeToan];
const ketoanOrAdmin = [loginRequired, requireSuperAdminOrKeToan];

// Helper log thao tác thiết lập
async function logThietLap(hanhDong, noiDung, req) {
    try {
        const user = req.user || {};
        await KeToanLichSuThietLap.create({
            hanh_dong: hanhDong,
            noi_dung: noiDung,
            nguoi_thao_tac_id: user.id || null,
            nguoi_thao_tac_ten: user.fullname || user.username || 'Kế toán',
            chuc_vu: isSuperAdminUser(req) ? 'Super Admin' : 'Kế toán',
            created_at: new Date(),
        });
    } catch (err) {
        console.warn('Lỗi ghi log KeToanLichSuThietLap:', err.message);
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. DANH MỤC KHOẢN CHI & THIẾT LẬP KẾ TOÁN
// ─────────────────────────────────────────────────────────────────────────────

// GET /api/ketoan/danh-muc-khoan-chi
router.get('/danh-muc-khoan-chi', ketoanOrAdmin, async (req, res) => {
    try {
        const list = await KeToanDanhMucKhoanChi.findAll({
            order: [['thu_tu_hien_thi', 'ASC'], ['id', 'ASC']],
        });
        const mapped = list.map((c) => ({
            ...c.toJSON(),
            don_gia_mac_dinh: parseFloat(c.don_gia_mac_dinh) || 0,
        }));
        return res.json({ ok: true, data: mapped });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err.message });
    }
});

// POST /api/ketoan/danh-muc-khoan-chi
router.post('/danh-muc-khoan-chi', ketoanOrAdmin, async (req, res) => {
    const t = await sequelize.transaction();
    try {
        const {
            id,
            ma_khoan_chi,
            ten_khoan_chi,
            loai_tinh,
            don_gia_mac_dinh,
            tan_suat,
            thu_tu_hien_thi,
            kich_hoat,
            ghi_chu,
        } = req.body;

        if (!ten_khoan_chi || !ten_khoan_chi.trim()) {
            await t.rollback();
            return res.status(400).json({ ok: false, error: 'Tên khoản chi không được để trống' });
        }

        let record;
        if (id) {
            record = await KeToanDanhMucKhoanChi.findByPk(id, { transaction: t });
            if (!record) {
                await t.rollback();
                return res.status(404).json({ ok: false, error: 'Không tìm thấy khoản chi' });
            }

            const oldTen = record.ten_khoan_chi;
            const oldDonGia = record.don_gia_mac_dinh;

            await record.update(
                {
                    ten_khoan_chi: ten_khoan_chi.trim(),
                    loai_tinh: loai_tinh || record.loai_tinh,
                    don_gia_mac_dinh: don_gia_mac_dinh !== undefined ? parseFloat(don_gia_mac_dinh) || 0 : record.don_gia_mac_dinh,
                    tan_suat: tan_suat || record.tan_suat,
                    thu_tu_hien_thi: thu_tu_hien_thi !== undefined ? parseInt(thu_tu_hien_thi, 10) : record.thu_tu_hien_thi,
                    kich_hoat: kich_hoat !== undefined ? Boolean(kich_hoat) : record.kich_hoat,
                    ghi_chu: ghi_chu !== undefined ? ghi_chu : record.ghi_chu,
                },
                { transaction: t }
            );

            await t.commit();
            await logThietLap(
                'CAP_NHAT_KHOAN_CHI',
                `Cập nhật khoản chi "${record.ten_khoan_chi}" (Đơn giá cũ: ${parseFloat(oldDonGia).toLocaleString('vi-VN')}đ → mới: ${parseFloat(record.don_gia_mac_dinh).toLocaleString('vi-VN')}đ, Kích hoạt: ${record.kich_hoat})`,
                req
            );
            return res.json({
                ok: true,
                data: {
                    ...record.toJSON(),
                    don_gia_mac_dinh: parseFloat(record.don_gia_mac_dinh) || 0,
                },
            });
        } else {
            const maKey = ma_khoan_chi && ma_khoan_chi.trim()
                ? ma_khoan_chi.trim().toLowerCase().replace(/[^a-z0-9_]/g, '_')
                : `kc_${Date.now()}`;

            const existing = await KeToanDanhMucKhoanChi.findOne({ where: { ma_khoan_chi: maKey }, transaction: t });
            if (existing) {
                await t.rollback();
                return res.status(400).json({ ok: false, error: `Mã khoản chi "${maKey}" đã tồn tại` });
            }

            record = await KeToanDanhMucKhoanChi.create(
                {
                    ma_khoan_chi: maKey,
                    ten_khoan_chi: ten_khoan_chi.trim(),
                    loai_tinh: loai_tinh || 'truc_tiep',
                    don_gia_mac_dinh: parseFloat(don_gia_mac_dinh) || 0,
                    tan_suat: tan_suat || 'dinh_ky',
                    thu_tu_hien_thi: parseInt(thu_tu_hien_thi, 10) || 0,
                    kich_hoat: kich_hoat !== undefined ? Boolean(kich_hoat) : true,
                    ghi_chu: ghi_chu || '',
                },
                { transaction: t }
            );

            await t.commit();
            await logThietLap(
                'THEM_KHOAN_CHI',
                `Thêm khoản chi mới "${record.ten_khoan_chi}" (Mã: ${record.ma_khoan_chi}, Cách tính: ${record.loai_tinh}, Đơn giá: ${parseFloat(record.don_gia_mac_dinh).toLocaleString('vi-VN')}đ)`,
                req
            );
            return res.json({
                ok: true,
                data: {
                    ...record.toJSON(),
                    don_gia_mac_dinh: parseFloat(record.don_gia_mac_dinh) || 0,
                },
            });
        }
    } catch (err) {
        await t.rollback();
        return res.status(500).json({ ok: false, error: err.message });
    }
});

// DELETE /api/ketoan/danh-muc-khoan-chi/:id (Soft deactivation only to preserve audit history)
router.delete('/danh-muc-khoan-chi/:id', ketoanOrAdmin, async (req, res) => {
    try {
        const record = await KeToanDanhMucKhoanChi.findByPk(req.params.id);
        if (!record) return res.status(404).json({ ok: false, error: 'Không tìm thấy khoản chi' });

        // Kiểm tra xem khoản chi đã được dùng trong chi tiết kỳ nào chưa
        const usedCount = await KeToanChiTietKhoanChi.count({ where: { khoan_chi_id: record.id } });
        if (usedCount > 0) {
            // Khoản đã được sử dụng trong lịch sử chỉ được ngừng sử dụng, không xóa
            await record.update({ kich_hoat: false });
            await logThietLap('NGUNG_KICH_HOAT_KHOAN_CHI', `Ngừng kích hoạt khoản chi "${record.ten_khoan_chi}" (đã sử dụng trong ${usedCount} bản ghi chi tiết)`, req);
            return res.json({ ok: true, message: 'Khoản chi đã được dùng trong lịch sử nên đã chuyển sang trạng thái Ngừng sử dụng để bảo toàn dữ liệu.' });
        } else {
            await record.destroy();
            await logThietLap('XOA_KHOAN_CHI', `Xóa vĩnh viễn khoản chi chưa sử dụng "${record.ten_khoan_chi}"`, req);
            return res.json({ ok: true, message: 'Đã xóa khoản chi thành công.' });
        }
    } catch (err) {
        return res.status(500).json({ ok: false, error: err.message });
    }
});

// GET /api/ketoan/lich-su-thiet-lap
router.get('/lich-su-thiet-lap', ketoanOrAdmin, async (req, res) => {
    try {
        const history = await KeToanLichSuThietLap.findAll({
            order: [['created_at', 'DESC']],
            limit: 100,
        });
        return res.json({ ok: true, data: history });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err.message });
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. QUẢN LÝ KỲ TỔNG HỢP CHI TRẢ
// ─────────────────────────────────────────────────────────────────────────────

// GET /api/ketoan/ky-tong-hop
router.get('/ky-tong-hop', ketoanViewOrAdmin, async (req, res) => {
    try {
        const reportWindow = await getReportMaxAllowedDate();
        const todayVN = reportWindow.todayVN;
        const maxAllowedDate = reportWindow.maxAllowedDate;

        const list = await KeToanKyTongHop.findAll({
            order: [['tu_ngay', 'DESC'], ['id', 'DESC']],
        });
        const mapped = [];
        for (const k of list) {
            const isSystemKy = k.ten_ky?.toLowerCase().includes('hệ thống') || k.created_by_name === 'Hệ thống';
            // Chỉ tự động đồng bộ den_ngay theo maxAllowedDate nếu là KỲ HỆ THỐNG đang diễn ra
            if (isSystemKy && k.trang_thai === 'dang_dien_ra' && maxAllowedDate >= k.tu_ngay && k.den_ngay !== maxAllowedDate) {
                await k.update({ den_ngay: maxAllowedDate, ngay_lap: todayVN });
            }
            const isDaChot = k.trang_thai === 'da_chot';
            const ngayLap = k.ngay_lap || (isDaChot ? (k.den_ngay || (k.ngay_chot ? String(k.ngay_chot).substring(0, 10) : todayVN)) : todayVN);
            mapped.push({
                ...k.toJSON(),
                ngay_lap: ngayLap,
            });
        }
        return res.json({ ok: true, data: mapped, max_allowed_date: maxAllowedDate, today: todayVN });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err.message });
    }
});

// POST /api/ketoan/ky-tong-hop
router.post('/ky-tong-hop', ketoanOrAdmin, async (req, res) => {
    try {
        const { ten_ky, tu_ngay, den_ngay, ngay_lap, ghi_chu } = req.body;

        if (!ten_ky || !ten_ky.trim()) {
            return res.status(400).json({ ok: false, error: 'Vui lòng nhập tên kỳ tổng hợp' });
        }
        if (!tu_ngay || !den_ngay) {
            return res.status(400).json({ ok: false, error: 'Vui lòng chọn từ ngày và đến ngày' });
        }
        if (tu_ngay > den_ngay) {
            return res.status(400).json({ ok: false, error: 'Từ ngày không được lớn hơn Đến ngày' });
        }

        // Kiểm tra không được chồng lấn khoảng ngày với các kỳ đã có (BỎ QUA KỲ HỆ THỐNG)
        const overlapping = await KeToanKyTongHop.findOne({
            where: {
                ten_ky: { [Op.notILike]: '%hệ thống%' },
                [Op.or]: [{ created_by_name: null }, { created_by_name: { [Op.ne]: 'Hệ thống' } }],
                tu_ngay: { [Op.lte]: den_ngay },
                den_ngay: { [Op.gte]: tu_ngay },
            },
        });
        if (overlapping) {
            return res.status(400).json({
                ok: false,
                error: `Khoảng ngày (${tu_ngay} → ${den_ngay}) bị chồng lấn với kỳ "${overlapping.ten_ky}" (${overlapping.tu_ngay} → ${overlapping.den_ngay})! Vui lòng chọn khoảng ngày không trùng lặp.`,
            });
        }

        // Chỉ cho phép tạo kỳ khi khoảng ngày đã đến hạn cho phép và đã chốt đầy đủ điểm danh bán trú
        const chotCheck = await checkAttendanceFinalizedForRange(tu_ngay, den_ngay);
        if (!chotCheck.ok) {
            return res.status(400).json({
                ok: false,
                error: chotCheck.error_message,
                unfinalized_summary: chotCheck.summary_by_date,
            });
        }

        const user = req.user || {};
        const ky = await KeToanKyTongHop.create({
            ten_ky: ten_ky.trim(),
            tu_ngay,
            den_ngay,
            ngay_lap: ngay_lap || new Date().toISOString().split('T')[0],
            trang_thai: 'dang_dien_ra',
            ghi_chu: ghi_chu || '',
            created_by_id: user.id || null,
            created_by_name: user.fullname || user.username || 'Kế toán',
        });

        await logThietLap(
            'TAO_KY_TONG_HOP',
            `Tạo kỳ tổng hợp mới "${ky.ten_ky}" (Phạm vi: ${ky.tu_ngay} → ${ky.den_ngay})`,
            req
        );

        // Tự động khởi tạo dữ liệu nhân sự và các khoản định kỳ từ kỳ trước
        await ensureKyDataFromDb(ky);
        await ky.reload();

        // Tự động cập nhật lại Kỳ hệ thống (nếu có) để bắt đầu tiếp nối ngay sau kỳ vừa tạo
        const systemKy = await KeToanKyTongHop.findOne({
            where: {
                id: { [Op.ne]: ky.id },
                [Op.or]: [
                    { ten_ky: { [Op.iLike]: '%hệ thống%' } },
                    { created_by_name: 'Hệ thống' },
                ],
            },
        });
        if (systemKy) {
            const nextSysTuNgay = addDays(den_ngay, 1);
            const todayVN = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date());
            const nextSysDenNgay = todayVN >= nextSysTuNgay ? todayVN : nextSysTuNgay;
            await systemKy.update({
                tu_ngay: nextSysTuNgay,
                den_ngay: nextSysDenNgay,
                ngay_lap: todayVN,
            });
            // Làm mới dữ liệu công trực tự động của kỳ hệ thống theo khoảng ngày mới
            await KeToanChiTietKhoanChi.destroy({ where: { ky_id: systemKy.id, nguon_cap_nhat: 'csdl_tu_dong' } });
            await ensureKyDataFromDb(systemKy);
        }

        await syncKyTrucFromKeToan();
        return res.json({ ok: true, data: ky });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err.message });
    }
});

// Helper: tính lại tổng tiền của 1 người nhận & cả kỳ
async function recalculateKyTotals(kyId, transaction = null, singleNnId = null) {
    const t = transaction;

    if (singleNnId) {
        const nn = await KeToanNguoiNhan.findByPk(singleNnId, { transaction: t });
        if (nn) {
            const chiTiets = await KeToanChiTietKhoanChi.findAll({ where: { nguoi_nhan_id: nn.id }, transaction: t });
            const nnTongTien = chiTiets.reduce(
                (sum, ct) => sum + (ct.duoc_chon === false ? 0 : (parseFloat(ct.thanh_tien) || 0)),
                0
            );

            const thanhToans = await KeToanThanhToanChiTiet.findAll({ where: { nguoi_nhan_id: nn.id }, transaction: t });
            const nnDaChi = thanhToans.reduce((sum, tt) => sum + parseFloat(tt.so_tien || 0), 0);

            let trangThaiTt = 'chua_chi';
            if (nnDaChi >= nnTongTien && nnTongTien > 0) {
                trangThaiTt = 'da_chi_du';
            } else if (nnDaChi > 0) {
                trangThaiTt = 'chi_mot_phan';
            }

            await nn.update(
                {
                    tong_tien: nnTongTien,
                    da_thanh_toan: nnDaChi,
                    trang_thai_tt: trangThaiTt,
                },
                { transaction: t }
            );
        }
    } else {
        // Tối ưu hóa: gom nhóm bằng SQL SUM (chỉ cộng các khoản đang được tích chọn duoc_chon != false)
        const [ctSums, ttSums, nguoiNhans] = await Promise.all([
            KeToanChiTietKhoanChi.findAll({
                attributes: [
                    'nguoi_nhan_id',
                    [
                        sequelize.fn(
                            'COALESCE',
                            sequelize.fn(
                                'SUM',
                                sequelize.literal('CASE WHEN COALESCE("duoc_chon", true) THEN "thanh_tien" ELSE 0 END')
                            ),
                            0
                        ),
                        'total_amount',
                    ],
                ],
                where: { ky_id: kyId },
                group: ['nguoi_nhan_id'],
                raw: true,
                transaction: t,
            }),
            KeToanThanhToanChiTiet.findAll({
                attributes: [
                    'nguoi_nhan_id',
                    [sequelize.fn('COALESCE', sequelize.fn('SUM', sequelize.col('so_tien')), 0), 'total_paid'],
                ],
                where: { ky_id: kyId },
                group: ['nguoi_nhan_id'],
                raw: true,
                transaction: t,
            }),
            KeToanNguoiNhan.findAll({ where: { ky_id: kyId }, transaction: t }),
        ]);

        const ctSumMap = {};
        ctSums.forEach((r) => {
            ctSumMap[r.nguoi_nhan_id] = parseFloat(r.total_amount) || 0;
        });

        const ttSumMap = {};
        ttSums.forEach((r) => {
            ttSumMap[r.nguoi_nhan_id] = parseFloat(r.total_paid) || 0;
        });

        for (const nn of nguoiNhans) {
            const nnTongTien = ctSumMap[nn.id] || 0;
            const nnDaChi = ttSumMap[nn.id] || 0;

            let trangThaiTt = 'chua_chi';
            if (nnDaChi >= nnTongTien && nnTongTien > 0) {
                trangThaiTt = 'da_chi_du';
            } else if (nnDaChi > 0) {
                trangThaiTt = 'chi_mot_phan';
            }

            if (
                parseFloat(nn.tong_tien) !== nnTongTien ||
                parseFloat(nn.da_thanh_toan) !== nnDaChi ||
                nn.trang_thai_tt !== trangThaiTt
            ) {
                await nn.update(
                    {
                        tong_tien: nnTongTien,
                        da_thanh_toan: nnDaChi,
                        trang_thai_tt: trangThaiTt,
                    },
                    { transaction: t }
                );
            }
        }
    }

    // Cập nhật tổng kỳ trong 1 câu SQL SUM nhanh
    const [totals] = await sequelize.query(
        `SELECT COUNT(id) as total_count, COALESCE(SUM(tong_tien), 0) as total_amount, COALESCE(SUM(da_thanh_toan), 0) as total_paid FROM core_ke_toan_nguoi_nhan WHERE ky_id = :kyId`,
        { replacements: { kyId }, transaction: t, type: sequelize.QueryTypes.SELECT }
    );

    await KeToanKyTongHop.update(
        {
            tong_so_nguoi: parseInt(totals?.total_count) || 0,
            tong_tien: parseFloat(totals?.total_amount) || 0,
            tong_da_thanh_toan: parseFloat(totals?.total_paid) || 0,
        },
        { where: { id: kyId }, transaction: t }
    );
}

// GET /api/ketoan/ky-tong-hop/:id
router.get('/ky-tong-hop/:id', ketoanViewOrAdmin, async (req, res) => {
    try {
        const ky = await KeToanKyTongHop.findByPk(req.params.id);
        if (!ky) return res.status(404).json({ ok: false, error: 'Không tìm thấy kỳ tổng hợp' });

        const reportWindow = await getReportMaxAllowedDate();
        const todayVN = reportWindow.todayVN;
        const maxAllowedDate = reportWindow.maxAllowedDate;
        const isSystemKy = ky.ten_ky?.toLowerCase().includes('hệ thống') || ky.created_by_name === 'Hệ thống';
        if (isSystemKy && ky.trang_thai === 'dang_dien_ra' && maxAllowedDate >= ky.tu_ngay && ky.den_ngay !== maxAllowedDate) {
            await ky.update({ den_ngay: maxAllowedDate, ngay_lap: todayVN });
        }

        // Xác định cấu hình danh mục cột khoản chi
        const dm = await KeToanDanhMucKhoanChi.findAll({
            where: { kich_hoat: true },
            order: [['thu_tu_hien_thi', 'ASC'], ['id', 'ASC']],
        });
        const danhMucColumns = dm.map((c) => ({
            id: c.id,
            ma_khoan_chi: c.ma_khoan_chi,
            ten_khoan_chi: c.ten_khoan_chi,
            loai_tinh: c.loai_tinh,
            don_gia_mac_dinh: parseFloat(c.don_gia_mac_dinh) || 0,
            tan_suat: c.tan_suat,
            thu_tu_hien_thi: c.thu_tu_hien_thi,
        }));

        const columnTotals = {};
        danhMucColumns.forEach((col) => {
            columnTotals[col.ma_khoan_chi] = 0;
        });

        let rows = [];

        // Khi kỳ đang diễn ra (hoặc chưa chốt): Tính toán trực tiếp số tiền từ công trực CSDL và cấu hình đơn giá
        // Tính toán tức thì trong RAM (chỉ 2 câu SELECT thay vì 270 câu UPDATE qua mạng)
        if (ky.trang_thai !== 'da_chot') {
            // Đồng bộ tự động các thay đổi mới nhất từ lịch phân công & điểm danh (chỉ ghi DB những ô thực sự thay đổi)
            await ensureKyDataFromDb(ky);

            const existingNguoiNhans = await KeToanNguoiNhan.findAll({
                where: { ky_id: ky.id },
                include: [
                    { model: KeToanChiTietKhoanChi, as: 'chi_tiet_khoan_chi' },
                    { model: KeToanThanhToanChiTiet, as: 'lich_su_thanh_toan' },
                ],
                order: [['stt', 'ASC'], ['id', 'ASC']],
            });

            rows = existingNguoiNhans.map((nn, idx) => {
                const chiTietMap = {};
                let rowTotal = 0;

                danhMucColumns.forEach((col) => {
                    const ct = nn.chi_tiet_khoan_chi?.find((c) => c.ma_khoan_chi === col.ma_khoan_chi);
                    const duocChon = ct ? ct.duoc_chon !== false : true;
                    const rawAmt = parseFloat(ct?.thanh_tien) || 0;
                    const amt = duocChon ? rawAmt : 0;
                    const soNgay = Math.round(parseFloat(ct?.so_ngay) || 0);
                    const donGia = parseFloat(ct?.don_gia) || col.don_gia_mac_dinh;

                    chiTietMap[col.ma_khoan_chi] = {
                        id: ct?.id,
                        ma_khoan_chi: col.ma_khoan_chi,
                        loai_tinh: ct?.loai_tinh || col.loai_tinh,
                        tan_suat: ct?.tan_suat || col.tan_suat || 'dinh_ky',
                        so_ngay: soNgay,
                        don_gia: donGia,
                        tien_nguon: parseFloat(ct?.tien_nguon) || 0,
                        tien_nhap: parseFloat(ct?.tien_nhap) || 0,
                        tien_dieu_chinh: parseFloat(ct?.tien_dieu_chinh) || 0,
                        ly_do_dieu_chinh: ct?.ly_do_dieu_chinh || '',
                        thanh_tien: amt,
                        thanh_tien_goc: rawAmt,
                        duoc_chon: duocChon,
                        nguon_cap_nhat: ct?.nguon_cap_nhat || 'csdl_tu_dong',
                        ghi_chu: ct?.ghi_chu || '',
                    };
                    columnTotals[col.ma_khoan_chi] += amt;
                    rowTotal += amt;
                });

                const daThanhToan = parseFloat(nn.da_thanh_toan) || 0;
                return {
                    id: nn.id,
                    stt: nn.stt || idx + 1,
                    nhan_su_id: nn.nhan_su_id,
                    ma_dinh_danh: nn.ma_dinh_danh,
                    ho_ten: nn.ho_ten,
                    so_tai_khoan: nn.so_tai_khoan || '',
                    tong_tien: rowTotal,
                    da_thanh_toan: daThanhToan,
                    con_lai: Math.max(0, rowTotal - daThanhToan),
                    trang_thai_tt: nn.trang_thai_tt || 'chua_chi',
                    ghi_chu: nn.ghi_chu || '',
                    chi_tiet: chiTietMap,
                    lich_su_thanh_toan: nn.lich_su_thanh_toan || [],
                };
            });
        } else {
            // Khi đã chốt kỳ: lấy dữ liệu từ snapshot hoặc bảng lưu trữ
            const nguoiNhans = await KeToanNguoiNhan.findAll({
                where: { ky_id: ky.id },
                order: [['stt', 'ASC'], ['ho_ten', 'ASC']],
                include: [
                    { model: KeToanChiTietKhoanChi, as: 'chi_tiet_khoan_chi' },
                    { model: KeToanThanhToanChiTiet, as: 'lich_su_thanh_toan' },
                ],
            });
            if (nguoiNhans.length > 0) {
                rows = nguoiNhans.map((nn, idx) => {
                    const chiTietMap = {};
                    let computedRowTotal = 0;
                    (nn.chi_tiet_khoan_chi || []).forEach((ct) => {
                        const duocChon = ct.duoc_chon !== false;
                        const rawAmt = parseFloat(ct.thanh_tien) || 0;
                        const amt = duocChon ? rawAmt : 0;
                        chiTietMap[ct.ma_khoan_chi] = {
                            id: ct.id,
                            ma_khoan_chi: ct.ma_khoan_chi,
                            loai_tinh: ct.loai_tinh,
                            tan_suat: ct.tan_suat || 'dinh_ky',
                            so_ngay: Math.round(parseFloat(ct.so_ngay) || 0),
                            don_gia: parseFloat(ct.don_gia) || 0,
                            tien_nguon: parseFloat(ct.tien_nguon) || 0,
                            tien_nhap: parseFloat(ct.tien_nhap) || 0,
                            tien_dieu_chinh: parseFloat(ct.tien_dieu_chinh) || 0,
                            ly_do_dieu_chinh: ct.ly_do_dieu_chinh || '',
                            thanh_tien: amt,
                            thanh_tien_goc: rawAmt,
                            duoc_chon: duocChon,
                            nguon_cap_nhat: ct.nguon_cap_nhat || 'csdl_tu_dong',
                            ghi_chu: ct.ghi_chu || '',
                        };
                        if (columnTotals[ct.ma_khoan_chi] !== undefined) {
                            columnTotals[ct.ma_khoan_chi] += amt;
                            computedRowTotal += amt;
                        }
                    });
                    const tongTien = computedRowTotal || parseFloat(nn.tong_tien) || 0;
                    const daThanhToan = parseFloat(nn.da_thanh_toan) || 0;
                    return {
                        id: nn.id,
                        stt: idx + 1,
                        nhan_su_id: nn.nhan_su_id,
                        ho_ten: nn.ho_ten,
                        so_tai_khoan: nn.so_tai_khoan || '',
                        tong_tien: tongTien,
                        da_thanh_toan: daThanhToan,
                        con_lai: Math.max(0, tongTien - daThanhToan),
                        trang_thai_tt: nn.trang_thai_tt,
                        ghi_chu: nn.ghi_chu || '',
                        chi_tiet: chiTietMap,
                        lich_su_thanh_toan: nn.lich_su_thanh_toan || [],
                    };
                });
            } else {
                // Fallback nếu chưa có snapshot
                const { sortedStaff } = await fetchAttendanceSourceData(ky.tu_ngay, ky.den_ngay);
                rows = sortedStaff.map((p, idx) => {
                    const chiTietMap = {};
                    let rowTotal = 0;
                    danhMucColumns.forEach((col) => {
                        const amt = p.amounts[col.ma_khoan_chi] || 0;
                        chiTietMap[col.ma_khoan_chi] = {
                            ma_khoan_chi: col.ma_khoan_chi,
                            loai_tinh: col.loai_tinh,
                            thanh_tien: amt,
                        };
                        columnTotals[col.ma_khoan_chi] += amt;
                        rowTotal += amt;
                    });
                    return {
                        id: p.nhan_su_id || idx + 1,
                        stt: idx + 1,
                        nhan_su_id: p.nhan_su_id,
                        ho_ten: p.ho_ten,
                        so_tai_khoan: p.so_tai_khoan || '',
                        tong_tien: rowTotal,
                        da_thanh_toan: 0,
                        con_lai: rowTotal,
                        trang_thai_tt: 'chua_chi',
                        ghi_chu: '',
                        chi_tiet: chiTietMap,
                        lich_su_thanh_toan: [],
                    };
                });
            }
        }

        const grandTotal = rows.reduce((s, r) => s + r.tong_tien, 0);
        const grandPaid = rows.reduce((s, r) => s + r.da_thanh_toan, 0);

        const isDaChot = ky.trang_thai === 'da_chot';
        const computedNgayLap = isDaChot
            ? (ky.den_ngay || (ky.ngay_chot ? String(ky.ngay_chot).substring(0, 10) : todayVN))
            : todayVN;
        const currentUser = req.user || {};
        const effectiveCreatedByName = currentUser.fullname || currentUser.username || ky.created_by_name || 'Kế toán';
        const kyPayload = {
            ...ky.toJSON(),
            ngay_lap: computedNgayLap,
            created_by_name: effectiveCreatedByName,
        };

        return res.json({
            ok: true,
            data: {
                ky: kyPayload,
                max_allowed_date: maxAllowedDate,
                columns: danhMucColumns,
                rows,
                columnTotals,
                grandTotal,
                grandPaid,
                grandRemaining: Math.max(0, grandTotal - grandPaid),
            },
        });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err.message });
    }
});

// PUT /api/ketoan/ky-tong-hop/:id (Cập nhật thông tin kỳ - Super Admin có toàn quyền can thiệp)
router.put('/ky-tong-hop/:id', ketoanOrAdmin, async (req, res) => {
    try {
        const ky = await KeToanKyTongHop.findByPk(req.params.id);
        if (!ky) return res.status(404).json({ ok: false, error: 'Không tìm thấy kỳ tổng hợp' });

        const isSuperAdmin = isSuperAdminUser(req);
        if (ky.trang_thai === 'da_chot' && !isSuperAdmin) {
            return res.status(400).json({ ok: false, error: 'Kỳ đã chốt, chỉ Quản trị viên cấp cao (Super Admin) mới có quyền chỉnh sửa thông tin kỳ' });
        }

        const { ten_ky, tu_ngay, den_ngay, ngay_lap, ghi_chu, trang_thai } = req.body;
        if (tu_ngay && den_ngay && tu_ngay > den_ngay) {
            return res.status(400).json({ ok: false, error: 'Từ ngày không được lớn hơn Đến ngày' });
        }

        const targetTu = tu_ngay || ky.tu_ngay;
        const targetDen = den_ngay || ky.den_ngay;
        const overlapping = await KeToanKyTongHop.findOne({
            where: {
                id: { [Op.ne]: ky.id },
                ten_ky: { [Op.notILike]: '%hệ thống%' },
                [Op.or]: [{ created_by_name: null }, { created_by_name: { [Op.ne]: 'Hệ thống' } }],
                tu_ngay: { [Op.lte]: targetDen },
                den_ngay: { [Op.gte]: targetTu },
            },
        });
        if (overlapping) {
            return res.status(400).json({
                ok: false,
                error: `Khoảng ngày (${targetTu} → ${targetDen}) bị chồng lấn với kỳ "${overlapping.ten_ky}" (${overlapping.tu_ngay} → ${overlapping.den_ngay})!`,
            });
        }

        const oldTuNgay = ky.tu_ngay;
        const oldDenNgay = ky.den_ngay;
        const dateChanged = (tu_ngay && tu_ngay !== oldTuNgay) || (den_ngay && den_ngay !== oldDenNgay);
        if (dateChanged) {
            const chotCheck = await checkAttendanceFinalizedForRange(targetTu, targetDen);
            if (!chotCheck.ok) {
                return res.status(400).json({
                    ok: false,
                    error: chotCheck.error_message,
                    unfinalized_summary: chotCheck.summary_by_date,
                });
            }
        }

        const updateFields = {
            ten_ky: ten_ky ? ten_ky.trim() : ky.ten_ky,
            tu_ngay: tu_ngay || ky.tu_ngay,
            den_ngay: den_ngay || ky.den_ngay,
            ngay_lap: ngay_lap || ky.ngay_lap,
            ghi_chu: ghi_chu !== undefined ? ghi_chu : ky.ghi_chu,
        };

        // Super Admin có thể can thiệp trạng thái kỳ
        if (isSuperAdmin && trang_thai) {
            updateFields.trang_thai = trang_thai;
            if (trang_thai === 'dang_dien_ra') {
                updateFields.ngay_chot = null;
                updateFields.nguoi_chot_id = null;
                updateFields.nguoi_chot_ten = null;
                try {
                    const kyTruc = await KyTrucGV.findOne({ where: { tu_ngay: ky.tu_ngay } });
                    if (kyTruc && kyTruc.trang_thai === 'da_chot') {
                        await kyTruc.update({ trang_thai: 'dang_dien_ra', ngay_chot: null, nguoi_chot_id: null });
                    }
                } catch (syncErr) {
                    console.warn('Lỗi đồng bộ KyTrucGV:', syncErr.message);
                }
            } else if (trang_thai === 'da_chot') {
                const chotCheck = await checkAttendanceFinalizedForRange(updateFields.tu_ngay, updateFields.den_ngay, { expandRelatedMonth: true });
                if (!chotCheck.ok) {
                    return res.status(400).json({ ok: false, error: chotCheck.error_message, unfinalized_summary: chotCheck.summary_by_date });
                }
                if (!ky.ngay_chot) {
                    updateFields.ngay_chot = new Date();
                    updateFields.nguoi_chot_id = req.user?.id || null;
                    updateFields.nguoi_chot_ten = req.user?.fullname || req.user?.username || 'Super Admin';
                }
            }
        }

        await ky.update(updateFields);

        // Nếu kỳ đang diễn ra và ngày tháng thay đổi: tự động đồng bộ lại số liệu chấm công theo khoảng ngày mới
        if (ky.trang_thai !== 'da_chot' && dateChanged) {
            await ensureKyDataFromDb(ky);
        }

        await logThietLap(
            'CAP_NHAT_KY',
            `Cập nhật thông tin kỳ tổng hợp "${ky.ten_ky}" (ID: ${ky.id}, Trạng thái: ${ky.trang_thai})`,
            req
        );

        await syncKyTrucFromKeToan();
        return res.json({ ok: true, data: ky });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err.message });
    }
});

// DELETE /api/ketoan/ky-tong-hop/:id (Xóa kỳ - Super Admin có quyền xóa mọi kỳ, cascade chi tiết)
router.delete('/ky-tong-hop/:id', ketoanOrAdmin, async (req, res) => {
    const t = await sequelize.transaction();
    try {
        const ky = await KeToanKyTongHop.findByPk(req.params.id, { transaction: t });
        if (!ky) {
            await t.rollback();
            return res.status(404).json({ ok: false, error: 'Không tìm thấy kỳ tổng hợp' });
        }

        const isSuperAdmin = isSuperAdminUser(req);
        if (ky.trang_thai === 'da_chot' && !isSuperAdmin) {
            await t.rollback();
            return res.status(403).json({ ok: false, error: 'Kỳ đã chốt sổ. Chỉ Quản trị viên cấp cao (Super Admin) mới có quyền xóa kỳ này.' });
        }

        // Xóa liên hoàn (cascade) dữ liệu con tránh lỗi ràng buộc khóa ngoại
        await KeToanThanhToanChiTiet.destroy({ where: { ky_id: ky.id }, transaction: t });
        await KeToanChiTietKhoanChi.destroy({ where: { ky_id: ky.id }, transaction: t });
        await KeToanNguoiNhan.destroy({ where: { ky_id: ky.id }, transaction: t });
        await ky.destroy({ transaction: t });

        await t.commit();
        await syncKyTrucFromKeToan();
        await logThietLap('XOA_KY_TONG_HOP', `Xóa kỳ tổng hợp "${ky.ten_ky}" (ID: ${ky.id}, Trạng thái: ${ky.trang_thai}) và toàn bộ dữ liệu liên quan`, req);
        return res.json({ ok: true, message: `Đã xóa thành công kỳ "${ky.ten_ky}" cùng toàn bộ dữ liệu liên quan.` });
    } catch (err) {
        await t.rollback();
        return res.status(500).json({ ok: false, error: err.message });
    }
});

// ── Helper cộng ngày ─────────────────────────────────────────────────────────────
function addDays(dateStr, n) {
    if (!dateStr) return '';
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(y, m - 1, d + n);
    const yy = dt.getFullYear();
    const mm = String(dt.getMonth() + 1).padStart(2, '0');
    const dd = String(dt.getDate()).padStart(2, '0');
    return `${yy}-${mm}-${dd}`;
}

// ── Helper sắp xếp tiếng Việt theo Họ Tên ──────────────────────────────────────────
const getSortNames = (fullName) => {
    if (!fullName) return { first: '', middle: '', last: '' };
    const cleanName = fullName.replace(/\s*\(.*?\)\s*/g, '').trim();
    const parts = cleanName.split(/\s+/);
    const first = parts.pop() || '';
    const last = parts.length > 0 ? parts[0] : '';
    const middle = parts.slice(1).join(' ');
    return { first, middle, last };
};

const sortGvByName = (list) => {
    if (!Array.isArray(list)) return [];
    return [...list].sort((a, b) => {
        const nameA = getSortNames(a.ho_ten || a.name || '');
        const nameB = getSortNames(b.ho_ten || b.name || '');
        let cmp = nameA.first.localeCompare(nameB.first, 'vi');
        if (cmp !== 0) return cmp;
        cmp = nameA.last.localeCompare(nameB.last, 'vi');
        if (cmp !== 0) return cmp;
        return nameA.middle.localeCompare(nameB.middle, 'vi');
    });
};

// ── Danh sách nhân sự cơ sở (CHỈ dùng để khởi tạo danh bạ & STK; mọi số tiền lấy từ CSDL chấm công hoặc kế thừa từ kỳ trước) ──
const BASELINE_STAFF_ALLOWANCES = [
    { ho_ten: 'Trần Bá Lâm', so_tk: '0397854806' },
    { ho_ten: 'Trần Nhật Tân', so_tk: '060146415418' },
    { ho_ten: 'Phan Thanh Nhật', so_tk: '0931158262' },
    { ho_ten: 'Bùi Thanh Toàn', so_tk: '050128831239' },
    { ho_ten: 'Lê Hoàng Hà', so_tk: '0908345603' },
    { ho_ten: 'Đỗ Văn Thương', so_tk: '0342184452' },
    { ho_ten: 'Đỗ Ngọc Bích Vân', so_tk: '060297153784' },
    { ho_ten: 'Đặng Thị Yến', so_tk: '060146446712' },
    { ho_ten: 'Phạm Thị Thanh Hà', so_tk: '0903832423' },
    { ho_ten: 'Đào Thị Cẩm Hạnh', so_tk: '060146399773' },
    { ho_ten: 'Trần Nhật Thiên Thanh', so_tk: '060310096671' },
    { ho_ten: 'Trần Thị Kim Thoại', so_tk: '0388706578' },
    { ho_ten: 'Đinh Thị Tuyết Lan', so_tk: '060253956685' },
    { ho_ten: 'Mai Thị Tường Vi', so_tk: '0935595079' },
    { ho_ten: 'Lê Thị Huyền Nhung', so_tk: '0586613647' },
    { ho_ten: 'Cao Thị Mai Huệ', so_tk: '060275595589' },
    { ho_ten: 'Bùi Phùng Đức Anh', so_tk: '060183474475' },
    { ho_ten: 'Hoàng Thanh Thủy', so_tk: '0387574502' },
    { ho_ten: 'Trần Thị Hồng Cẩm', so_tk: '060325382506' },
    { ho_ten: 'Vũ Quốc Phong', so_tk: '123698898888' },
    { ho_ten: 'Huỳnh Đức Vịnh', so_tk: '0909930164' },
    { ho_ten: 'Lý Công Thành', so_tk: '060326149384' },
    { ho_ten: 'Nguyễn Thị Nhung', so_tk: '060962014341' },
    { ho_ten: 'Nguyễn Ngọc Cầm', so_tk: '06014646453' },
    { ho_ten: 'Mai Quỳnh Châu', so_tk: '060326378898' },
    { ho_ten: 'Huỳnh Duy Khoa', so_tk: '060818237416' },
    { ho_ten: 'Bùi Xuân Kim Sa', so_tk: '' },
    { ho_ten: 'Hồ Quang Thịnh', so_tk: '' },
];

// Helper query lấy công ăn & công ngủ thực tế từ CSDL trong khoảng ngày hợp lệ (không tính trước các ngày tương lai chưa diễn ra)
async function fetchAttendanceSourceData(startDate, endDate, options = {}) {
    let donGiaAn = 100000;
    let donGiaNgu = 180000;
    let donGiaYTe = 70000;
    let donGiaGsBanTru = 250000;

    const reportWindow = await getReportMaxAllowedDate();
    const effectiveEnd = (options.capAtReportCutoff !== false && endDate > reportWindow.maxAllowedDate)
        ? reportWindow.maxAllowedDate
        : endDate;
    const hasValidRange = Boolean(startDate && effectiveEnd && startDate <= effectiveEnd);

    const [cauHinh, chgNgu, dmList, allDbTeachers, phanCongAll, yTeRecords] = await Promise.all([
        CauHinhHeThong.findOne(),
        CauHinhGia.findOne({
            where: { loai_truc: 1, ngay_ap_dung: { [Op.lte]: endDate } },
            order: [['ngay_ap_dung', 'DESC']],
            raw: true,
        }),
        KeToanDanhMucKhoanChi.findAll().catch(() => []),
        GiaoVien.findAll({ attributes: ['id', 'ho_ten', 'so_tai_khoan', 'nhiem_vu'] }),
        hasValidRange
            ? PhanCongTrucGV.findAll({
                where: {
                    ngay: { [Op.between]: [startDate, effectiveEnd] },
                    loai_truc: { [Op.in]: [0, 1] },
                    xac_nhan_truc: { [Op.ne]: false },
                },
                attributes: ['id', 'ngay', 'loai_truc', 'ma_gv_id', 'ma_gv_truc_thay_id', 'ten_gv_truc_thay', 'nhiem_vu'],
                include: [
                    { association: 'giao_vien', attributes: ['id', 'ho_ten', 'so_tai_khoan', 'nhiem_vu'] },
                    { association: 'giao_vien_truc_thay', attributes: ['id', 'ho_ten', 'so_tai_khoan', 'nhiem_vu'] },
                ],
                order: [['ngay', 'ASC']],
            })
            : Promise.resolve([]),
        hasValidRange
            ? DiemDanhYTe.findAll({
                where: { ngay: { [Op.between]: [startDate, effectiveEnd] } },
                order: [['ngay', 'ASC']],
                raw: true,
            })
            : Promise.resolve([]),
    ]);

    if (cauHinh) {
        if (cauHinh.phu_cap_gs_an) donGiaAn = parseInt(cauHinh.phu_cap_gs_an, 10) || 100000;
        if (cauHinh.phu_cap_y_te) donGiaYTe = parseInt(cauHinh.phu_cap_y_te, 10) || 70000;
        if (cauHinh.phu_cap_gs_ban_tru) donGiaGsBanTru = parseInt(cauHinh.phu_cap_gs_ban_tru, 10) || 250000;
    }
    if (chgNgu && chgNgu.don_gia) donGiaNgu = parseFloat(chgNgu.don_gia);

    // Đọc đơn giá chuẩn từ Danh mục khoản chi (Kế toán quản lý trực tiếp)
    const dmMap = {};
    dmList.forEach((d) => (dmMap[d.ma_khoan_chi] = d));

    if (dmMap['truc_phong']?.don_gia_mac_dinh && parseFloat(dmMap['truc_phong'].don_gia_mac_dinh) > 0) {
        donGiaNgu = parseFloat(dmMap['truc_phong'].don_gia_mac_dinh);
    }
    if (dmMap['bt_an']?.don_gia_mac_dinh && parseFloat(dmMap['bt_an'].don_gia_mac_dinh) > 0) {
        donGiaAn = parseFloat(dmMap['bt_an'].don_gia_mac_dinh);
    }
    if (dmMap['y_te']?.don_gia_mac_dinh && parseFloat(dmMap['y_te'].don_gia_mac_dinh) > 0) {
        donGiaYTe = parseFloat(dmMap['y_te'].don_gia_mac_dinh);
    }
    if (dmMap['gs_ban_tru']?.don_gia_mac_dinh && parseFloat(dmMap['gs_ban_tru'].don_gia_mac_dinh) > 0) {
        donGiaGsBanTru = parseFloat(dmMap['gs_ban_tru'].don_gia_mac_dinh);
    }
    let donGiaThietBi = 100000;
    if (cauHinh && cauHinh.phu_cap_truc_tbi) {
        donGiaThietBi = parseInt(cauHinh.phu_cap_truc_tbi, 10) || 100000;
    }
    if (dmMap['thiet_bi']?.don_gia_mac_dinh && parseFloat(dmMap['thiet_bi'].don_gia_mac_dinh) > 0) {
        donGiaThietBi = parseFloat(dmMap['thiet_bi'].don_gia_mac_dinh);
    }
    let donGiaGsAn = 100000;
    if (dmMap['gs_an']?.don_gia_mac_dinh && parseFloat(dmMap['gs_an'].don_gia_mac_dinh) > 0) {
        donGiaGsAn = parseFloat(dmMap['gs_an'].don_gia_mac_dinh);
    }

    // Lấy danh sách giáo viên từ CSDL để chuẩn hóa tra cứu STK & ID
    const dbTeacherMap = {};
    allDbTeachers.forEach((t) => {
        dbTeacherMap[t.ho_ten.trim().toLowerCase()] = t;
    });

    // 1. Phân công trực ăn & ngủ
    const phanCongAn = phanCongAll.filter((pc) => pc.loai_truc === 0);
    const phanCongNgu = phanCongAll.filter((pc) => pc.loai_truc === 1);

    const activeDatesSet = new Set();
    phanCongAn.forEach((pc) => activeDatesSet.add(pc.ngay));
    const soNgayBanTru = activeDatesSet.size;
    const gsBanTruStats = computeGsBanTruStats(activeDatesSet, donGiaGsBanTru);
    const { soNgayGsPhong, soNgayGsVinh } = gsBanTruStats;
    const yTeStats = computeYTeStats(activeDatesSet, yTeRecords, donGiaYTe, null, 'y_te');
    const thietBiStats = computeYTeStats(activeDatesSet, yTeRecords, donGiaThietBi, null, 'thiet_bi');
    const soNgayYTe = yTeStats.totalDays;
    const soNgayThietBi = thietBiStats.totalDays;

    const anByGv = {};
    const seenAn = new Set();
    phanCongAn.forEach((pc) => {
        let gvId, name, stk = '', nhiemVu = 0;
        if (pc.ma_gv_truc_thay_id) {
            gvId = pc.ma_gv_truc_thay_id;
            name = pc.giao_vien_truc_thay?.ho_ten || pc.ten_gv_truc_thay?.trim() || `GV #${pc.ma_gv_truc_thay_id}`;
            stk = pc.giao_vien_truc_thay?.so_tai_khoan || '';
            nhiemVu = pc.giao_vien_truc_thay?.nhiem_vu ?? 0;
            if (!stk && dbTeacherMap[name.toLowerCase()]) {
                stk = dbTeacherMap[name.toLowerCase()].so_tai_khoan || '';
            }
        } else if (pc.ten_gv_truc_thay && pc.ten_gv_truc_thay.trim()) {
            name = pc.ten_gv_truc_thay.trim();
            const matched = dbTeacherMap[name.toLowerCase()];
            if (matched) {
                gvId = matched.id;
                name = matched.ho_ten;
                stk = matched.so_tai_khoan || '';
                nhiemVu = matched.nhiem_vu ?? 0;
            } else {
                gvId = `ext_${name}`;
            }
        } else {
            gvId = pc.ma_gv_id;
            name = pc.giao_vien?.ho_ten || `GV #${pc.ma_gv_id}`;
            stk = pc.giao_vien?.so_tai_khoan || '';
            nhiemVu = pc.giao_vien?.nhiem_vu ?? 0;
            if (!stk && dbTeacherMap[name.toLowerCase()]) {
                stk = dbTeacherMap[name.toLowerCase()].so_tai_khoan || '';
            }
        }

        const key = `${gvId}_${pc.ngay}`;
        if (seenAn.has(key)) return;
        seenAn.add(key);

        const normKey = name.trim().toLowerCase();
        const isGsAn = pc.nhiem_vu === 1 || nhiemVu === 1;
        if (!anByGv[normKey]) {
            anByGv[normKey] = {
                nhan_su_id: typeof gvId === 'number' ? gvId : null,
                ho_ten: name,
                so_tai_khoan: stk,
                nhiem_vu: nhiemVu,
                so_ca_an: 0,
                so_ca_bt_an: 0,
                so_ca_gs_an: 0,
                tien_bt_an: 0,
                tien_gs_an: 0,
            };
        }
        anByGv[normKey].so_ca_an += 1;
        if (isGsAn) {
            anByGv[normKey].so_ca_gs_an += 1;
            anByGv[normKey].tien_gs_an += donGiaGsAn || donGiaAn;
        } else {
            anByGv[normKey].so_ca_bt_an += 1;
            anByGv[normKey].tien_bt_an += donGiaAn;
        }
    });

    // 2. Phân công trực ngủ (đã lấy từ phanCongAll)

    const nguByGv = {};
    const seenNgu = new Set();
    phanCongNgu.forEach((pc) => {
        let gvId, name, stk = '';
        if (pc.ma_gv_truc_thay_id) {
            gvId = pc.ma_gv_truc_thay_id;
            name = pc.giao_vien_truc_thay?.ho_ten || pc.ten_gv_truc_thay?.trim() || `GV #${pc.ma_gv_truc_thay_id}`;
            stk = pc.giao_vien_truc_thay?.so_tai_khoan || '';
            if (!stk && dbTeacherMap[name.toLowerCase()]) {
                stk = dbTeacherMap[name.toLowerCase()].so_tai_khoan || '';
            }
        } else if (pc.ten_gv_truc_thay && pc.ten_gv_truc_thay.trim()) {
            name = pc.ten_gv_truc_thay.trim();
            const matched = dbTeacherMap[name.toLowerCase()];
            if (matched) {
                gvId = matched.id;
                name = matched.ho_ten;
                stk = matched.so_tai_khoan || '';
            } else {
                gvId = `ext_${name}`;
            }
        } else {
            gvId = pc.ma_gv_id;
            name = pc.giao_vien?.ho_ten || `GV #${pc.ma_gv_id}`;
            stk = pc.giao_vien?.so_tai_khoan || '';
            if (!stk && dbTeacherMap[name.toLowerCase()]) {
                stk = dbTeacherMap[name.toLowerCase()].so_tai_khoan || '';
            }
        }

        const key = `${gvId}_${pc.ngay}`;
        if (seenNgu.has(key)) return;
        seenNgu.add(key);

        const normKey = name.trim().toLowerCase();
        if (!nguByGv[normKey]) {
            nguByGv[normKey] = {
                nhan_su_id: typeof gvId === 'number' ? gvId : null,
                ho_ten: name,
                so_tai_khoan: stk,
                so_ca_ngu: 0,
                tien_ngu: 0,
            };
        }
        nguByGv[normKey].so_ca_ngu += 1;
        nguByGv[normKey].tien_ngu += donGiaNgu;
    });

    // 3. Hợp nhất danh sách nhân sự từ BASELINE_STAFF_ALLOWANCES + Chấm công + Giáo viên
    const personMap = {};

    // Thêm nhân sự gốc
    BASELINE_STAFF_ALLOWANCES.forEach((base) => {
        const clean = base.ho_ten.trim().toLowerCase();
        const dbT = dbTeacherMap[clean];
        personMap[clean] = {
            ho_ten: base.ho_ten,
            so_tai_khoan: base.so_tk || dbT?.so_tai_khoan || '',
            nhan_su_id: dbT?.id || null,
            baseAllowances: base,
        };
    });

    // Bổ sung người có trực ăn hoặc ngủ
    [...Object.keys(anByGv), ...Object.keys(nguByGv)].forEach((clean) => {
        if (!personMap[clean]) {
            const an = anByGv[clean];
            const ngu = nguByGv[clean];
            const dbT = dbTeacherMap[clean];
            const hoTen = an?.ho_ten || ngu?.ho_ten || dbT?.ho_ten || clean;
            personMap[clean] = {
                ho_ten: hoTen,
                so_tai_khoan: an?.so_tai_khoan || ngu?.so_tai_khoan || dbT?.so_tai_khoan || '',
                nhan_su_id: an?.nhan_su_id || ngu?.nhan_su_id || dbT?.id || null,
                baseAllowances: {},
            };
        }
    });

    // Bổ sung STK & ID từ CSDL giáo viên cho những người có trong danh sách
    Object.keys(personMap).forEach((clean) => {
        const dbT = dbTeacherMap[clean];
        if (dbT) {
            if (!personMap[clean].nhan_su_id) personMap[clean].nhan_su_id = dbT.id;
            if (!personMap[clean].so_tai_khoan && dbT.so_tai_khoan) personMap[clean].so_tai_khoan = dbT.so_tai_khoan;
        }
    });

    // 5. Tính toán chi tiết các khoản từ CSDL chấm công cho từng người (các khoản nhập trực tiếp luôn lấy từ CSDL kỳ trước)
    const calculatedStaff = Object.values(personMap).map((p) => {
        const clean = p.ho_ten.trim().toLowerCase();
        const anInfo = anByGv[clean];
        const nguInfo = nguByGv[clean];

        const isMaiQuynhChau = isMaiQuynhChauName(p.ho_ten);
        const isVuQuocPhong = isVuQuocPhongName(clean);
        const isHuynhDucVinh = isHuynhDucVinhName(clean);
        const isNhatTan = isTranNhatTanName(p.ho_ten);

        // 1. Trực phòng (nguon_truc_ngu)
        const truc_phong = (nguInfo?.so_ca_ngu || 0) * donGiaNgu;

        // 2 & 3 & 6. Các khoản phụ cấp nhập trực tiếp không gán cứng trong code (kế thừa từ CSDL kỳ trước)
        const vs_bv = 0;
        const tiep_nhan_vd = 0;
        const cap_nhat_tt = 0;

        // 4. Chăm sóc Y tế (y_te): Châu là Y tế (Tính theo bảng điểm danh Y tế riêng nghiepvu_diemdanh_y_te × ĐG Y tế)
        let y_te = 0;
        let so_ngay_y_te = 0;
        if (isMaiQuynhChau && yTeStats.hasRealData) {
            so_ngay_y_te = yTeStats.totalDays;
            y_te = yTeStats.totalMoney;
        }

        // 5. Bán trú ăn (bt_an) — Cô Mai Quỳnh Châu: Kiểm tra bán trú Vệ sinh an toàn thực phẩm (số ngày điểm danh Y tế × 100.000đ)
        let bt_an = 0;
        let so_ca_bt_an = anInfo?.so_ca_bt_an || 0;
        if (isMaiQuynhChau) {
            so_ca_bt_an = yTeStats.hasRealData ? yTeStats.totalDays : 0;
            bt_an = so_ca_bt_an * donGiaAn;
        } else if (anInfo) {
            bt_an = anInfo.tien_bt_an || 0;
        }

        // 7. Thiết bị (thiet_bi): Trần Nhật Tân là thiết bị (Tính theo CSDL điểm danh Thiết bị điện × ĐG Thiết bị)
        let thiet_bi = 0;
        let so_ngay_thiet_bi = 0;
        if (isNhatTan && thietBiStats.hasRealData) {
            so_ngay_thiet_bi = thietBiStats.totalDays;
            thiet_bi = thietBiStats.totalMoney;
        }

        // 8. Giám sát ăn (gs_an)
        let gs_an = 0;
        if (isMaiQuynhChau) {
            gs_an = (anInfo && anInfo.tien_gs_an) ? anInfo.tien_gs_an : (soNgayBanTru > 0 ? soNgayBanTru * donGiaGsAn : 0);
        } else if (anInfo && anInfo.tien_gs_an > 0) {
            gs_an = anInfo.tien_gs_an;
        }

        // 9. Giám sát bán trú (gs_ban_tru):
        //    - Vũ Quốc Phong: Thứ 2, Thứ 3 × đơn giá (250.000đ/ngày)
        //    - Huỳnh Đức Vịnh: Thứ 4, Thứ 5 × đơn giá (250.000đ/ngày)
        let gs_ban_tru = 0;
        let so_ngay_gs_ban_tru = 0;
        if (isVuQuocPhong) {
            so_ngay_gs_ban_tru = soNgayGsPhong;
            gs_ban_tru = soNgayGsPhong * donGiaGsBanTru;
        } else if (isHuynhDucVinh) {
            so_ngay_gs_ban_tru = soNgayGsVinh;
            gs_ban_tru = soNgayGsVinh * donGiaGsBanTru;
        }

        return {
            ho_ten: p.ho_ten,
            so_tai_khoan: p.so_tai_khoan,
            nhan_su_id: p.nhan_su_id,
            amounts: {
                truc_phong,
                vs_bv,
                tiep_nhan_vd,
                y_te,
                bt_an,
                cap_nhat_tt,
                thiet_bi,
                gs_an,
                gs_ban_tru,
            },
            counts: {
                so_ca_ngu: nguInfo?.so_ca_ngu || 0,
                so_ca_an: so_ca_bt_an,
                so_ca_gs_an: anInfo?.so_ca_gs_an || (isMaiQuynhChau ? soNgayBanTru : 0),
                so_ngay_ban_tru: soNgayBanTru,
                so_ngay_y_te,
                so_ngay_thiet_bi,
                so_ngay_gs_ban_tru,
            },
        };
    });

    // Sắp xếp tiếng Việt chuẩn
    const sortedStaff = sortGvByName(calculatedStaff);

    return {
        sortedStaff,
        donGiaAn,
        donGiaNgu,
        donGiaYTe,
        donGiaGsBanTru,
        donGiaThietBi,
        donGiaGsAn,
        soNgayBanTru,
        soNgayYTe,
        soNgayThietBi,
        soNgayGsPhong,
        soNgayGsVinh,
        gsBanTruStats,
        yTeStats,
        thietBiStats,
    };
}

// Tính toán giá trị chuẩn từ CSDL cho một khoản chi của 1 nhân sự
function computeCategorySourceValues(maKhoanChi, cleanName, person, cat, rates) {
    const {
        donGiaAn,
        donGiaNgu,
        donGiaYTe,
        donGiaGsBanTru,
        donGiaThietBi,
        donGiaGsAn,
        soNgayBanTru,
        soNgayYTe,
        soNgayThietBi,
        soNgayGsPhong,
        soNgayGsVinh,
    } = rates;
    const isMaiQuynhChau = isMaiQuynhChauName(cleanName);
    const isNhatTan = isTranNhatTanName(cleanName);

    let soNgay = 0;
    let donGia = parseFloat(cat?.don_gia_mac_dinh) || 0;
    let tienNguon = 0;
    let tienNhap = 0;
    const tanSuat = cat?.tan_suat || 'dinh_ky';

    if (maKhoanChi === 'truc_phong') {
        donGia = donGiaNgu || donGia || 180000;
        soNgay = person?.counts?.so_ca_ngu || 0;
        tienNguon = soNgay * donGia;
    } else if (maKhoanChi === 'bt_an') {
        donGia = donGiaAn || donGia || 100000;
        if (isMaiQuynhChau) {
            soNgay = person?.counts?.so_ngay_y_te ?? person?.counts?.so_ca_an ?? soNgayYTe ?? 0;
            tienNguon = person?.amounts?.bt_an ?? (soNgay * donGia);
        } else {
            tienNguon = person?.amounts?.bt_an || 0;
            soNgay = person?.counts?.so_ca_an || (tienNguon > 0 && donGia > 0 ? Math.round(tienNguon / donGia) : 0);
        }
    } else if (maKhoanChi === 'gs_an') {
        donGia = donGiaGsAn || donGia || 100000;
        tienNguon = person?.amounts?.gs_an || 0;
        soNgay = isMaiQuynhChau
            ? (soNgayBanTru || 0)
            : (person?.counts?.so_ca_gs_an || (tienNguon > 0 && donGia > 0 ? Math.round(tienNguon / donGia) : 0));
        if (tienNguon === 0 && soNgay > 0) tienNguon = soNgay * donGia;
    } else if (maKhoanChi === 'thiet_bi') {
        donGia = donGiaThietBi || donGia || 100000;
        soNgay = isNhatTan ? (person?.counts?.so_ngay_thiet_bi ?? soNgayThietBi ?? 0) : 0;
        tienNguon = isNhatTan ? (person?.amounts?.thiet_bi ?? (soNgay * donGia)) : 0;
    } else if (maKhoanChi === 'y_te') {
        donGia = donGiaYTe || donGia || 70000;
        soNgay = isMaiQuynhChau ? (person?.counts?.so_ngay_y_te ?? soNgayYTe ?? 0) : 0;
        tienNguon = isMaiQuynhChau ? (person?.amounts?.y_te ?? (soNgay * donGia)) : 0;
    } else if (maKhoanChi === 'gs_ban_tru') {
        donGia = donGiaGsBanTru || donGia || 250000;
        if (isHuynhDucVinhName(cleanName)) {
            soNgay = soNgayGsVinh;
            tienNguon = soNgay * donGia;
        } else if (isVuQuocPhongName(cleanName)) {
            soNgay = soNgayGsPhong;
            tienNguon = soNgay * donGia;
        } else {
            tienNguon = person?.amounts?.gs_ban_tru || 0;
            if (tienNguon > 0 && soNgay === 0 && donGia > 0) soNgay = Math.round(tienNguon / donGia);
        }
    } else {
        // Cột trực tiếp (vs_bv, tiep_nhan_vd, cap_nhat_tt)
        tienNguon = person?.amounts?.[maKhoanChi] || 0;
        tienNhap = tienNguon;
    }

    soNgay = Math.round(soNgay || 0);
    return { soNgay, donGia, tienNguon, tienNhap, tanSuat };
}

function buildPriorKyWhere(ky) {
    return {
        id: { [Op.ne]: ky.id },
        [Op.or]: [
            { den_ngay: { [Op.lte]: ky.tu_ngay } },
            { id: { [Op.lt]: ky.id } },
        ],
    };
}

async function hasPriorKeToanKy(ky) {
    if (!ky) return false;
    const count = await KeToanKyTongHop.count({ where: buildPriorKyWhere(ky) });
    return count > 0;
}

// Tự động căn cứ vào CSDL và cập nhật toàn bộ công trực, phụ cấp cho kỳ nháp
async function ensureKyDataFromDb(ky) {
    if (!ky || ky.trang_thai === 'da_chot') return;

    const [
        sourceData,
        allCategories,
        priorKy,
        existingNguoiNhans,
    ] = await Promise.all([
        fetchAttendanceSourceData(ky.tu_ngay, ky.den_ngay),
        KeToanDanhMucKhoanChi.findAll({ where: { kich_hoat: true } }),
        KeToanKyTongHop.findOne({
            where: buildPriorKyWhere(ky),
            order: [['den_ngay', 'DESC'], ['id', 'DESC']],
            include: [
                {
                    model: KeToanNguoiNhan,
                    as: 'danh_sach_nguoi_nhan',
                    include: [{ model: KeToanChiTietKhoanChi, as: 'chi_tiet_khoan_chi' }],
                },
            ],
        }),
        KeToanNguoiNhan.findAll({
            where: { ky_id: ky.id },
            include: [{ model: KeToanChiTietKhoanChi, as: 'chi_tiet_khoan_chi' }],
        }),
    ]);
    const hasPriorKy = Boolean(priorKy);

    const { sortedStaff } = sourceData;
    const catMap = {};
    allCategories.forEach((c) => {
        catMap[c.ma_khoan_chi] = c;
    });

    const prevKyDetailsByPerson = {};
    const prevNnByPerson = {};
    if (priorKy && priorKy.danh_sach_nguoi_nhan) {
        priorKy.danh_sach_nguoi_nhan.forEach((pnn) => {
            const cName = pnn.ho_ten.trim().toLowerCase();
            prevNnByPerson[cName] = pnn;
            if (!prevKyDetailsByPerson[cName]) {
                prevKyDetailsByPerson[cName] = {};
            }
            (pnn.chi_tiet_khoan_chi || []).forEach((pct) => {
                if (!prevKyDetailsByPerson[cName][pct.ma_khoan_chi]) {
                    prevKyDetailsByPerson[cName][pct.ma_khoan_chi] = pct;
                }
            });
        });
    }

    // Bổ sung đầy đủ nhân sự từ kỳ trước (kể cả nhân sự thêm tay ngoài danh bạ) & kế thừa STK mới nhất từ kỳ trước
    const mergedStaffMap = new Map();
    sortedStaff.forEach((p) => {
        const clean = p.ho_ten.trim().toLowerCase();
        const pnn = prevNnByPerson[clean];
        mergedStaffMap.set(clean, {
            ...p,
            nhan_su_id: p.nhan_su_id || pnn?.nhan_su_id || null,
            so_tai_khoan: (pnn?.so_tai_khoan && String(pnn.so_tai_khoan).trim())
                ? String(pnn.so_tai_khoan).trim()
                : (p.so_tai_khoan || ''),
            ma_dinh_danh: pnn?.ma_dinh_danh || null,
        });
    });
    Object.entries(prevNnByPerson).forEach(([clean, pnn]) => {
        if (!mergedStaffMap.has(clean)) {
            mergedStaffMap.set(clean, {
                ho_ten: pnn.ho_ten.trim(),
                so_tai_khoan: pnn.so_tai_khoan ? String(pnn.so_tai_khoan).trim() : '',
                nhan_su_id: pnn.nhan_su_id || null,
                ma_dinh_danh: pnn.ma_dinh_danh || null,
                amounts: {},
                counts: {},
            });
        }
    });
    const finalStaffList = sortGvByName(Array.from(mergedStaffMap.values()));

    const nnByName = {};
    const ctMapByNnAndCol = new Map();
    existingNguoiNhans.forEach((nn) => {
        nnByName[nn.ho_ten.trim().toLowerCase()] = nn;
        (nn.chi_tiet_khoan_chi || []).forEach((ct) => {
            ctMapByNnAndCol.set(`${nn.id}_${ct.ma_khoan_chi}`, ct);
        });
    });

    const toCreateCts = [];
    let anyChanged = false;

    for (let idx = 0; idx < finalStaffList.length; idx++) {
        const person = finalStaffList[idx];
        const clean = person.ho_ten.trim().toLowerCase();
        let nn = nnByName[clean];

        if (!nn) {
            nn = await KeToanNguoiNhan.create({
                ky_id: ky.id,
                stt: idx + 1,
                nhan_su_id: person.nhan_su_id,
                ma_dinh_danh: person.ma_dinh_danh || (person.nhan_su_id ? `GV${person.nhan_su_id}` : `EXT_${Date.now()}_${idx}`),
                ho_ten: person.ho_ten.trim(),
                so_tai_khoan: person.so_tai_khoan ? String(person.so_tai_khoan).trim() : '',
                tong_tien: 0,
                da_thanh_toan: 0,
                trang_thai_tt: 'chua_chi',
            });
            nnByName[clean] = nn;
            anyChanged = true;
        } else {
            const updateFields = {};
            if (nn.stt !== idx + 1) updateFields.stt = idx + 1;
            if (person.so_tai_khoan && !nn.so_tai_khoan) {
                updateFields.so_tai_khoan = String(person.so_tai_khoan).trim();
            }
            if (person.nhan_su_id && !nn.nhan_su_id) {
                updateFields.nhan_su_id = person.nhan_su_id;
            }
            if (Object.keys(updateFields).length > 0) {
                await nn.update(updateFields);
                anyChanged = true;
            }
        }

        for (const maKhoanChi of Object.keys(catMap)) {
            const cat = catMap[maKhoanChi];
            let ct = ctMapByNnAndCol.get(`${nn.id}_${maKhoanChi}`);
            const isDirectCol = isDirectCategory(cat);

            // Với kỳ gốc đầu tiên (!hasPriorKy): bảo toàn nguyên vẹn mọi khoản nhập trực tiếp đang có trong CSDL
            if (!hasPriorKy && isDirectCol && ct && parseFloat(ct.thanh_tien) > 0) {
                continue;
            }

            const sourceVals = computeCategorySourceValues(
                maKhoanChi,
                clean,
                person,
                cat,
                sourceData
            );
            const soNgay = isDirectCol ? 0 : sourceVals.soNgay;
            const donGia = isDirectCol ? 0 : sourceVals.donGia;
            const prevCt = prevKyDetailsByPerson[clean]?.[maKhoanChi];
            const directRes = resolveDirectInheritance(cat, prevCt, sourceVals, { hasPriorKy });
            const tienNguon = directRes.tienNguon;
            const tienNhap = directRes.tienNhap;
            const tanSuat = directRes.tanSuat;
            const inheritedGhiChu = directRes.ghiChu;
            const targetDuocChon = directRes.duocChon !== false;
            const targetNguonCapNhat = directRes.nguonCapNhat;

            // Nếu ô đã được sửa thủ công trong kỳ này: vẫn giữ nguyên giá trị sửa tay (trừ 5 cột CSDL bắt buộc đồng bộ nếu chưa chỉnh tay trên điều chỉnh), chỉ cập nhật tiền nguồn CSDL để đối chiếu
            const isStrictAutoCsdlCol = ['truc_phong', 'bt_an', 'gs_an', 'y_te', 'thiet_bi'].includes(maKhoanChi);
            if (ct && (parseFloat(ct.tien_dieu_chinh) !== 0 || (!isStrictAutoCsdlCol && ct.nguon_cap_nhat === 'manual'))) {
                if (!isDirectCol && parseFloat(ct.tien_nguon) !== tienNguon) {
                    await ct.update({ tien_nguon: tienNguon });
                }
                continue;
            }

            const thanhTien = directRes.inherited
                ? directRes.thanhTien
                : (tienNhap > 0 ? tienNhap : tienNguon);

            if (ct) {
                if (thanhTien === 0 && soNgay === 0 && parseFloat(ct.tien_dieu_chinh) === 0) {
                    await ct.destroy();
                    anyChanged = true;
                    continue;
                }
                const needGhiChuSync = Boolean(inheritedGhiChu && !ct.ghi_chu);
                const curDuocChon = ct.duoc_chon !== false;
                if (
                    Math.round(parseFloat(ct.so_ngay) || 0) !== soNgay ||
                    parseFloat(ct.don_gia) !== donGia ||
                    parseFloat(ct.tien_nguon) !== tienNguon ||
                    parseFloat(ct.tien_nhap) !== tienNhap ||
                    parseFloat(ct.thanh_tien) !== thanhTien ||
                    ct.tan_suat !== tanSuat ||
                    curDuocChon !== targetDuocChon ||
                    ct.nguon_cap_nhat !== targetNguonCapNhat ||
                    needGhiChuSync
                ) {
                    const updateData = {
                        so_ngay: soNgay,
                        don_gia: donGia,
                        tien_nguon: tienNguon,
                        tien_nhap: tienNhap,
                        thanh_tien: thanhTien,
                        tan_suat: tanSuat,
                        duoc_chon: targetDuocChon,
                        nguon_cap_nhat: targetNguonCapNhat,
                    };
                    if (needGhiChuSync) {
                        updateData.ghi_chu = inheritedGhiChu;
                    }
                    await ct.update(updateData);
                    anyChanged = true;
                }
            } else if (thanhTien > 0 || soNgay > 0) {
                const defaultBtAnNote =
                    maKhoanChi === 'bt_an' && isMaiQuynhChauName(clean)
                        ? 'Kiểm tra bán trú Vệ sinh an toàn thực phẩm'
                        : '';
                toCreateCts.push({
                    nguoi_nhan_id: nn.id,
                    ky_id: ky.id,
                    khoan_chi_id: cat.id,
                    ma_khoan_chi: maKhoanChi,
                    loai_tinh: cat.loai_tinh,
                    so_ngay: soNgay,
                    don_gia: donGia,
                    tien_nguon: tienNguon,
                    tien_nhap: tienNhap,
                    tien_dieu_chinh: 0,
                    thanh_tien: thanhTien,
                    tan_suat: tanSuat,
                    duoc_chon: targetDuocChon,
                    nguon_cap_nhat: targetNguonCapNhat,
                    ghi_chu: inheritedGhiChu || defaultBtAnNote,
                });
            }
        }
    }

    if (toCreateCts.length > 0) {
        await KeToanChiTietKhoanChi.bulkCreate(toCreateCts);
    }

    if (anyChanged || toCreateCts.length > 0 || !(parseFloat(ky.tong_tien) > 0)) {
        await recalculateKyTotals(ky.id);
    }
}

// POST /api/ketoan/ky-tong-hop/:id/dong-bo-nguon
// Body: { preview: boolean, tu_ngay_override?: string, den_ngay_override?: string }
router.post('/ky-tong-hop/:id/dong-bo-nguon', ketoanOrAdmin, async (req, res) => {
    const { preview = false, tu_ngay_override, den_ngay_override } = req.body;
    try {
        const ky = await KeToanKyTongHop.findByPk(req.params.id);
        if (!ky) return res.status(404).json({ ok: false, error: 'Không tìm thấy kỳ tổng hợp' });
        if (ky.trang_thai === 'da_chot') {
            return res.status(400).json({ ok: false, error: 'Kỳ đã chốt, không được đồng bộ đè dữ liệu' });
        }

        const startDate = tu_ngay_override || ky.tu_ngay;
        const endDate = den_ngay_override || ky.den_ngay;

        // Ràng buộc: Chưa chốt điểm danh đầy đủ (kể cả hệ thống tự chốt) thì không được chốt/đồng bộ nguồn
        const chotCheck = await checkAttendanceFinalizedForRange(startDate, endDate, { expandRelatedMonth: true });
        if (!chotCheck.ok) {
            return res.status(400).json({
                ok: false,
                error: chotCheck.error_message,
                unfinalized_summary: chotCheck.summary_by_date,
            });
        }

        const {
            sortedStaff,
            donGiaAn,
            donGiaNgu,
            donGiaYTe,
            donGiaGsBanTru,
            donGiaThietBi,
            soNgayBanTru,
            soNgayYTe,
            soNgayThietBi,
            soNgayGsPhong,
            soNgayGsVinh,
        } = await fetchAttendanceSourceData(startDate, endDate);

        // Lấy danh mục khoản chi
        const allCategories = await KeToanDanhMucKhoanChi.findAll({ order: [['thu_tu_hien_thi', 'ASC']] });
        const catMap = {};
        allCategories.forEach((c) => {
            catMap[c.ma_khoan_chi] = c;
        });

        // Lấy danh sách người nhận hiện có trong kỳ
        const existingNguoiNhans = await KeToanNguoiNhan.findAll({
            where: { ky_id: ky.id },
            include: [{ model: KeToanChiTietKhoanChi, as: 'chi_tiet_khoan_chi' }],
        });

        const nnByName = {};
        existingNguoiNhans.forEach((nn) => {
            nnByName[nn.ho_ten.trim().toLowerCase()] = nn;
        });

        // So sánh biến động (Diff)
        const previewDiffs = [];
        sortedStaff.forEach((person) => {
            const clean = person.ho_ten.trim().toLowerCase();
            const existingNn = nnByName[clean];

            Object.keys(person.amounts).forEach((maKhoanChi) => {
                const cat = catMap[maKhoanChi];
                if (!cat || isDirectCategory(cat)) return;

                const newAmount = person.amounts[maKhoanChi] || 0;
                const existingCt = existingNn?.chi_tiet_khoan_chi?.find((c) => c.ma_khoan_chi === maKhoanChi);
                const currentAmount = parseFloat(existingCt?.tien_nguon || 0);

                if (newAmount !== currentAmount) {
                    previewDiffs.push({
                        ho_ten: person.ho_ten,
                        ten_khoan_chi: cat.ten_khoan_chi,
                        ma_khoan_chi: maKhoanChi,
                        so_tien_hien_tai: currentAmount,
                        so_tien_moi: newAmount,
                    });
                }
            });
        });

        // Nếu chỉ là preview thì trả về diff
        if (preview) {
            return res.json({
                ok: true,
                preview: true,
                data: {
                    tu_ngay: startDate,
                    den_ngay: endDate,
                    donGiaAn,
                    donGiaNgu,
                    donGiaYTe,
                    donGiaGsBanTru,
                    soNgayBanTru,
                    soNgayGsPhong,
                    soNgayGsVinh,
                    diffCount: previewDiffs.length,
                    diffs: previewDiffs,
                },
            });
        }

        // Thực hiện commit đồng bộ vào CSDL (bảo toàn các khoản điều chỉnh và giữ nguyên vẹn)
        const t = await sequelize.transaction();
        try {
            const ctMapByNnAndCol = new Map();
            existingNguoiNhans.forEach((enn) => {
                (enn.chi_tiet_khoan_chi || []).forEach((ct) => {
                    ctMapByNnAndCol.set(`${enn.id}_${ct.ma_khoan_chi}`, ct);
                });
            });
            const toCreateCts = [];

            for (let idx = 0; idx < sortedStaff.length; idx++) {
                const person = sortedStaff[idx];
                const clean = person.ho_ten.trim().toLowerCase();
                let nn = nnByName[clean];

                if (!nn) {
                    nn = await KeToanNguoiNhan.create(
                        {
                            ky_id: ky.id,
                            stt: idx + 1,
                            nhan_su_id: person.nhan_su_id,
                            ma_dinh_danh: person.nhan_su_id ? `GV${person.nhan_su_id}` : `EXT_${Date.now()}_${idx}`,
                            ho_ten: person.ho_ten.trim(),
                            so_tai_khoan: person.so_tai_khoan ? String(person.so_tai_khoan).trim() : '',
                            tong_tien: 0,
                            da_thanh_toan: 0,
                            trang_thai_tt: 'chua_chi',
                        },
                        { transaction: t }
                    );
                    nnByName[clean] = nn;
                } else {
                    const updateFields = { stt: idx + 1 };
                    if (person.so_tai_khoan && !nn.so_tai_khoan) {
                        updateFields.so_tai_khoan = String(person.so_tai_khoan).trim();
                    }
                    if (person.nhan_su_id && !nn.nhan_su_id) {
                        updateFields.nhan_su_id = person.nhan_su_id;
                    }
                    await nn.update(updateFields, { transaction: t });
                }

                // Cập nhật từng khoản chi cho người nhận
                const isMaiQuynhChau = isMaiQuynhChauName(clean);
                const isNhatTan = isTranNhatTanName(clean);

                for (const maKhoanChi of Object.keys(person.amounts)) {
                    const cat = catMap[maKhoanChi];
                    if (!cat || isDirectCategory(cat)) continue;

                    const newTienNguon = person.amounts[maKhoanChi] || 0;
                    let ct = ctMapByNnAndCol.get(`${nn.id}_${maKhoanChi}`);

                    let newSoNgay = ct ? Math.round(parseFloat(ct.so_ngay) || 0) : 0;
                    if (maKhoanChi === 'truc_phong') {
                        newSoNgay = person.counts.so_ca_ngu || 0;
                    } else if (maKhoanChi === 'bt_an') {
                        newSoNgay = isMaiQuynhChau ? (person.counts.so_ngay_y_te ?? soNgayYTe ?? 0) : (person.counts.so_ca_an || 0);
                    } else if (maKhoanChi === 'gs_an') {
                        newSoNgay = isMaiQuynhChau ? (soNgayBanTru || 0) : (person.counts.so_ca_gs_an || 0);
                    } else if (maKhoanChi === 'thiet_bi') {
                        newSoNgay = isNhatTan ? (person.counts.so_ngay_thiet_bi ?? soNgayThietBi ?? 0) : 0;
                    } else if (maKhoanChi === 'y_te') {
                        newSoNgay = isMaiQuynhChau ? (person.counts.so_ngay_y_te ?? soNgayYTe ?? 0) : 0;
                    } else if (maKhoanChi === 'gs_ban_tru') {
                        if (isHuynhDucVinhName(clean)) {
                            newSoNgay = soNgayGsVinh;
                        } else if (isVuQuocPhongName(clean)) {
                            newSoNgay = soNgayGsPhong;
                        }
                    }

                    if (ct) {
                        const tienDieuChinh = parseFloat(ct.tien_dieu_chinh) || 0;
                        const newThanhTien = newTienNguon + tienDieuChinh;
                        const updatePayload = {
                            tien_nguon: newTienNguon,
                            thanh_tien: newThanhTien,
                            so_ngay: newSoNgay,
                            nguon_cap_nhat: 'dong_bo_bao_cao',
                        };
                        if (maKhoanChi === 'gs_ban_tru' || maKhoanChi === 'y_te' || maKhoanChi === 'thiet_bi') {
                            updatePayload.don_gia = maKhoanChi === 'y_te' ? donGiaYTe : (maKhoanChi === 'thiet_bi' ? donGiaThietBi : donGiaGsBanTru);
                            updatePayload.tien_nhap = 0;
                        }
                        if (
                            parseFloat(ct.tien_nguon) !== newTienNguon ||
                            parseFloat(ct.thanh_tien) !== newThanhTien ||
                            Math.round(parseFloat(ct.so_ngay) || 0) !== newSoNgay ||
                            ((maKhoanChi === 'gs_ban_tru' || maKhoanChi === 'y_te' || maKhoanChi === 'thiet_bi') && (parseFloat(ct.tien_nhap) !== 0 || ct.nguon_cap_nhat === 'manual'))
                        ) {
                            await ct.update(updatePayload, { transaction: t });
                        }
                    } else if (newTienNguon > 0) {
                        toCreateCts.push({
                            nguoi_nhan_id: nn.id,
                            ky_id: ky.id,
                            khoan_chi_id: cat.id,
                            ma_khoan_chi: maKhoanChi,
                            loai_tinh: cat.loai_tinh,
                            so_ngay: newSoNgay,
                            don_gia: parseFloat(cat.don_gia_mac_dinh) || 0,
                            tien_nguon: newTienNguon,
                            tien_nhap: 0,
                            tien_dieu_chinh: 0,
                            thanh_tien: newTienNguon,
                            nguon_cap_nhat: 'dong_bo_bao_cao',
                            ghi_chu:
                                maKhoanChi === 'bt_an' && isMaiQuynhChau
                                    ? 'Kiểm tra bán trú Vệ sinh an toàn thực phẩm'
                                    : '',
                        });
                    }
                }
            }

            if (toCreateCts.length > 0) {
                await KeToanChiTietKhoanChi.bulkCreate(toCreateCts, { transaction: t });
            }

            await recalculateKyTotals(ky.id, t);
            await t.commit();

            await logThietLap(
                'DONG_BO_BAO_CAO',
                `Đồng bộ toàn bộ công trực và phụ cấp từ Báo cáo thống kê cho kỳ "${ky.ten_ky}" (${sortedStaff.length} người nhận)`,
                req
            );

            return res.json({
                ok: true,
                message: `Đồng bộ thành công dữ liệu từ Báo cáo thống kê cho ${sortedStaff.length} cán bộ, giáo viên.`,
            });
        } catch (err) {
            await t.rollback();
            throw err;
        }
    } catch (err) {
        return res.status(500).json({ ok: false, error: err.message });
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. QUẢN LÝ NGƯỜI NHẬN & CẬP NHẬT KHOẢN CHI CHI TIẾT
// ─────────────────────────────────────────────────────────────────────────────

// POST /api/ketoan/ky-tong-hop/:id/nguoi-nhan
router.post('/ky-tong-hop/:id/nguoi-nhan', ketoanOrAdmin, async (req, res) => {
    try {
        const ky = await KeToanKyTongHop.findByPk(req.params.id);
        if (!ky) return res.status(404).json({ ok: false, error: 'Không tìm thấy kỳ tổng hợp' });
        if (ky.trang_thai === 'da_chot') {
            return res.status(400).json({ ok: false, error: 'Kỳ đã chốt, không thể thêm người nhận' });
        }

        const { nhan_su_id, ho_ten, so_tai_khoan, ma_dinh_danh, ghi_chu } = req.body;

        let finalName = ho_ten ? ho_ten.trim() : '';
        let finalStk = so_tai_khoan ? String(so_tai_khoan).trim() : '';
        let finalNhanSuId = nhan_su_id ? parseInt(nhan_su_id, 10) : null;

        if (finalNhanSuId) {
            const gv = await GiaoVien.findByPk(finalNhanSuId);
            if (gv) {
                if (!finalName) finalName = gv.ho_ten;
                if (!finalStk && gv.so_tai_khoan) finalStk = gv.so_tai_khoan;
            }
        }

        if (!finalName) {
            return res.status(400).json({ ok: false, error: 'Vui lòng cung cấp họ và tên người nhận' });
        }

        // Kiểm tra xem đã có trong kỳ chưa
        let existing;
        if (finalNhanSuId) {
            existing = await KeToanNguoiNhan.findOne({ where: { ky_id: ky.id, nhan_su_id: finalNhanSuId } });
        }
        if (!existing) {
            existing = await KeToanNguoiNhan.findOne({ where: { ky_id: ky.id, ho_ten: finalName } });
        }

        if (existing) {
            return res.json({ ok: true, message: 'Người nhận đã tồn tại trong kỳ này', data: existing });
        }

        const currentMaxStt = await KeToanNguoiNhan.max('stt', { where: { ky_id: ky.id } }) || 0;

        const newNn = await KeToanNguoiNhan.create({
            ky_id: ky.id,
            nhan_su_id: finalNhanSuId,
            ma_dinh_danh: ma_dinh_danh ? ma_dinh_danh.trim() : (finalNhanSuId ? `GV${finalNhanSuId}` : `EXT_${Date.now()}`),
            ho_ten: finalName,
            so_tai_khoan: finalStk,
            tong_tien: 0,
            da_thanh_toan: 0,
            trang_thai_tt: 'chua_chi',
            ghi_chu: ghi_chu || '',
            stt: currentMaxStt + 1,
        });

        await recalculateKyTotals(ky.id);
        return res.json({ ok: true, data: newNn });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err.message });
    }
});

// DELETE /api/ketoan/ky-tong-hop/:id/nguoi-nhan/:nguoiNhanId
router.delete('/ky-tong-hop/:id/nguoi-nhan/:nguoiNhanId', ketoanOrAdmin, async (req, res) => {
    try {
        const ky = await KeToanKyTongHop.findByPk(req.params.id);
        if (!ky) return res.status(404).json({ ok: false, error: 'Không tìm thấy kỳ tổng hợp' });
        if (ky.trang_thai === 'da_chot') {
            return res.status(400).json({ ok: false, error: 'Kỳ đã chốt, không thể xóa người nhận' });
        }

        const nn = await KeToanNguoiNhan.findOne({ where: { id: req.params.nguoiNhanId, ky_id: ky.id } });
        if (!nn) return res.status(404).json({ ok: false, error: 'Không tìm thấy người nhận trong kỳ này' });

        await nn.destroy();
        await recalculateKyTotals(ky.id);

        return res.json({ ok: true, message: 'Đã xóa người nhận khỏi kỳ' });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err.message });
    }
});

// PUT /api/ketoan/ky-tong-hop/:id/nguoi-nhan/:nguoiNhanId
// Cho phép chỉnh sửa số tài khoản ngân hàng và ghi chú của người nhận trực tiếp tại bảng
router.put('/ky-tong-hop/:id/nguoi-nhan/:nguoiNhanId', ketoanOrAdmin, async (req, res) => {
    try {
        const ky = await KeToanKyTongHop.findByPk(req.params.id);
        if (!ky) return res.status(404).json({ ok: false, error: 'Không tìm thấy kỳ tổng hợp' });
        if (ky.trang_thai === 'da_chot') {
            return res.status(400).json({ ok: false, error: 'Kỳ đã chốt sổ, không thể chỉnh sửa số tài khoản hay ghi chú' });
        }

        let nn = null;
        const reqNnId = parseInt(req.params.nguoiNhanId, 10);
        if (!isNaN(reqNnId)) {
            nn = await KeToanNguoiNhan.findOne({ where: { id: reqNnId, ky_id: ky.id } });
        }
        if (!nn && req.body.ho_ten) {
            nn = await KeToanNguoiNhan.findOne({ where: { ho_ten: req.body.ho_ten.trim(), ky_id: ky.id } });
        }
        if (!nn && req.body.nhan_su_id) {
            nn = await KeToanNguoiNhan.findOne({ where: { nhan_su_id: req.body.nhan_su_id, ky_id: ky.id } });
        }

        const { so_tai_khoan, ghi_chu, ho_ten } = req.body;

        if (!nn) {
            if (!ho_ten || !ho_ten.trim()) {
                return res.status(404).json({ ok: false, error: 'Không tìm thấy người nhận trong kỳ này' });
            }
            const currentMaxStt = (await KeToanNguoiNhan.max('stt', { where: { ky_id: ky.id } })) || 0;
            nn = await KeToanNguoiNhan.create({
                ky_id: ky.id,
                nhan_su_id: req.body.nhan_su_id || null,
                ho_ten: ho_ten.trim(),
                so_tai_khoan: so_tai_khoan !== undefined ? String(so_tai_khoan).trim() : '',
                ghi_chu: ghi_chu !== undefined ? String(ghi_chu).trim() : '',
                tong_tien: 0,
                da_thanh_toan: 0,
                trang_thai_tt: 'chua_chi',
                stt: currentMaxStt + 1,
            });
        } else {
            const updates = {};
            if (so_tai_khoan !== undefined) {
                updates.so_tai_khoan = String(so_tai_khoan).trim();
                // Cập nhật đồng bộ vào bảng GiaoVien nếu có liên kết nhân sự
                if (nn.nhan_su_id) {
                    try {
                        const gv = await GiaoVien.findByPk(nn.nhan_su_id);
                        if (gv) {
                            await gv.update({ so_tai_khoan: updates.so_tai_khoan });
                        }
                    } catch (e) {
                        console.warn('Không thể đồng bộ số tài khoản sang GiaoVien:', e.message);
                    }
                }
            }
            if (ghi_chu !== undefined) {
                updates.ghi_chu = String(ghi_chu).trim();
            }
            if (ho_ten !== undefined && ho_ten.trim()) {
                updates.ho_ten = ho_ten.trim();
            }
            await nn.update(updates);
        }

        return res.json({ ok: true, data: nn, message: 'Đã cập nhật thông tin thành công' });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err.message });
    }
});

// Handler chung cập nhật giá trị ô của 1 người nhận (trực tiếp, ngày x đơn giá, hoặc điều chỉnh)
const handleUpdateChiTietKhoan = async (req, res) => {
    const t = await sequelize.transaction();
    try {
        const ky = await KeToanKyTongHop.findByPk(req.params.id, { transaction: t });
        if (!ky) {
            await t.rollback();
            return res.status(404).json({ ok: false, error: 'Không tìm thấy kỳ tổng hợp' });
        }
        const isSuperAdmin = isSuperAdminUser(req);
        if (ky.trang_thai === 'da_chot' && !isSuperAdmin) {
            await t.rollback();
            return res.status(400).json({ ok: false, error: 'Kỳ đã chốt, chỉ Quản trị viên cấp cao (Super Admin) mới có quyền chỉnh sửa số tiền' });
        }

        const targetNnId = req.body.nguoi_nhan_id || req.params.nguoiNhanId;
        const targetMaKhoanChi = req.body.ma_khoan_chi || req.params.maKhoanChi;
        const so_ngay = req.body.so_ngay;
        const don_gia = req.body.don_gia;
        const tien_nhap = req.body.tien_nhap !== undefined ? req.body.tien_nhap : req.body.so_tien_nhap;
        const tien_dieu_chinh = req.body.tien_dieu_chinh !== undefined ? req.body.tien_dieu_chinh : req.body.so_tien_dieu_chinh;
        const ly_do_dieu_chinh = req.body.ly_do_dieu_chinh;
        const ghi_chu = req.body.ghi_chu;
        const resetAuto = req.body.reset_auto === true;

        if (!targetNnId || !targetMaKhoanChi) {
            await t.rollback();
            return res.status(400).json({ ok: false, error: 'Thiếu thông tin người nhận hoặc khoản chi' });
        }

        let nn = await KeToanNguoiNhan.findOne({ where: { id: targetNnId, ky_id: ky.id }, transaction: t });
        if (!nn && req.body.ho_ten) {
            nn = await KeToanNguoiNhan.findOne({ where: { ho_ten: req.body.ho_ten.trim(), ky_id: ky.id }, transaction: t });
        }
        if (!nn) {
            await t.rollback();
            return res.status(404).json({ ok: false, error: 'Không tìm thấy người nhận' });
        }

        // Tìm cấu hình khoản chi
        const dm = await KeToanDanhMucKhoanChi.findOne({ where: { ma_khoan_chi: targetMaKhoanChi }, transaction: t });

        let ct = await KeToanChiTietKhoanChi.findOne({
            where: { nguoi_nhan_id: nn.id, ma_khoan_chi: targetMaKhoanChi },
            transaction: t,
        });

        const loaiTinh = dm?.loai_tinh || ct?.loai_tinh || 'truc_tiep';

        const cleanName = (nn.ho_ten || '').trim().toLowerCase();
        const isVuQuocPhong = isVuQuocPhongName(cleanName);
        const isHuynhDucVinh = isHuynhDucVinhName(cleanName);
        const isGsBanTruAssignee = isVuQuocPhong || isHuynhDucVinh;

        // 5 cột khóa bảo vệ từ CSDL chấm công thực tế (Super Admin có toàn quyền can thiệp khi có sai sót)
        const STRICT_LOCKED_CATEGORIES = ['truc_phong', 'bt_an', 'gs_an', 'y_te', 'thiet_bi'];
        if (STRICT_LOCKED_CATEGORIES.includes(targetMaKhoanChi) && !isSuperAdmin) {
            await t.rollback();
            let errorMsg = `Khoản chi "${dm?.ten_khoan_chi || targetMaKhoanChi}" được bảo vệ cố định từ CSDL chấm công thực tế, chỉ Quản trị viên cấp cao mới có quyền can thiệp.`;
            if (targetMaKhoanChi === 'truc_phong') {
                errorMsg = 'Khoản "Trực phòng (Ngủ 180k)" được tự động đồng bộ từ CSDL chấm công ngủ thực tế, chỉ Quản trị viên cấp cao mới có thể chỉnh sửa.';
            } else if (targetMaKhoanChi === 'bt_an') {
                errorMsg = 'Khoản "Bán trú ăn (KT 100k)" được tự động đồng bộ từ CSDL chấm công ăn thực tế, chỉ Quản trị viên cấp cao mới có thể chỉnh sửa.';
            } else if (targetMaKhoanChi === 'gs_an') {
                errorMsg = 'Khoản "Giám sát ăn (ĐG 100k)" được tự động đồng bộ từ CSDL chấm công giám sát thực tế, chỉ Quản trị viên cấp cao mới có thể chỉnh sửa.';
            } else if (targetMaKhoanChi === 'y_te') {
                errorMsg = 'Khoản "Y tế (ĐG 70k)" được tự động đồng bộ từ CSDL Điểm danh Y tế thực tế (Cô Mai Quỳnh Châu), chỉ Quản trị viên cấp cao mới có thể chỉnh sửa.';
            } else if (targetMaKhoanChi === 'thiet_bi') {
                errorMsg = 'Khoản "Trực thiết bị (ĐG 100k)" được tự động đồng bộ từ CSDL Điểm danh Thiết bị điện thực tế (Thầy Trần Nhật Tân), chỉ Quản trị viên cấp cao mới có thể chỉnh sửa.';
            }
            return res.status(400).json({ ok: false, error: errorMsg });
        }

        // Riêng khoản gs_ban_tru: cho phép nhân sự được phân công GS bán trú (Vũ Quốc Phong - T2,3; Huỳnh Đức Vịnh - T4,5) hoặc Super Admin chỉnh sửa
        if (targetMaKhoanChi === 'gs_ban_tru' && !isGsBanTruAssignee && !isSuperAdmin) {
            await t.rollback();
            return res.status(400).json({
                ok: false,
                error: 'Khoản "Giám sát bán trú" được tính tự động theo lịch trực (Vũ Quốc Phong: Thứ 2, 3; Huỳnh Đức Vịnh: Thứ 4, 5), chỉ cho phép chỉnh sửa đối với nhân sự phụ trách hoặc Quản trị viên cấp cao.',
            });
        }

        if (!isGsBanTruAssignee && !isSuperAdmin && loaiTinh.startsWith('nguon_')) {
            await t.rollback();
            return res.status(400).json({
                ok: false,
                error: `Khoản chi "${dm?.ten_khoan_chi || targetMaKhoanChi}" được tự động đồng bộ từ CSDL nghiệp vụ, chỉ Quản trị viên cấp cao mới có quyền can thiệp.`,
            });
        }

        const effectiveDonGia = don_gia !== undefined ? parseFloat(don_gia) || 0 : (ct?.don_gia || parseFloat(dm?.don_gia_mac_dinh) || 0);
        const effectiveSoNgay = so_ngay !== undefined ? Math.round(parseFloat(so_ngay) || 0) : Math.round(ct?.so_ngay || 0);
        const effectiveTienNhap = tien_nhap !== undefined ? parseFloat(tien_nhap) || 0 : (ct?.tien_nhap || 0);
        const effectiveDieuChinh = tien_dieu_chinh !== undefined ? parseFloat(tien_dieu_chinh) || 0 : (ct?.tien_dieu_chinh || 0);
        const effectiveTienNguon = ct ? parseFloat(ct.tien_nguon) || 0 : 0;

        // Tính thành tiền theo loại
        let thanhTien = 0;
        if (loaiTinh === 'so_ngay_don_gia' || loaiTinh === 'ngay_don_gia') {
            thanhTien = (effectiveSoNgay * effectiveDonGia) + effectiveDieuChinh;
        } else if (loaiTinh === 'nguon_truc_an' || loaiTinh === 'nguon_truc_ngu') {
            thanhTien = effectiveTienNguon + effectiveDieuChinh;
        } else {
            // truc_tiep
            thanhTien = effectiveTienNhap + effectiveDieuChinh;
        }

        const tan_suat = req.body.tan_suat;
        const reqDuocChon = req.body.duoc_chon !== undefined ? Boolean(req.body.duoc_chon) : (ct ? ct.duoc_chon !== false : true);

        // Nếu người dùng chọn "Lấy tự động theo ngày": khôi phục hoàn toàn số ngày & thành tiền từ CSDL
        if (resetAuto) {
            const [sourceData, hasPriorKy] = await Promise.all([
                fetchAttendanceSourceData(ky.tu_ngay, ky.den_ngay),
                hasPriorKeToanKy(ky),
            ]);
            const matchedPerson = sourceData.sortedStaff.find(
                (p) => p.ho_ten.trim().toLowerCase() === cleanName
            );
            const rawAutoVals = computeCategorySourceValues(
                targetMaKhoanChi,
                cleanName,
                matchedPerson,
                dm,
                sourceData
            );
            const autoVals = (isDirectCategory(dm) && hasPriorKy)
                ? { ...rawAutoVals, soNgay: 0, tienNguon: 0, tienNhap: 0 }
                : rawAutoVals;
            const autoThanhTien = autoVals.tienNhap > 0 ? autoVals.tienNhap : autoVals.tienNguon;
            if (ct) {
                await ct.update(
                    {
                        loai_tinh: loaiTinh,
                        tan_suat: tan_suat !== undefined ? tan_suat : (ct.tan_suat || autoVals.tanSuat || 'dinh_ky'),
                        so_ngay: autoVals.soNgay,
                        don_gia: autoVals.donGia,
                        tien_nguon: autoVals.tienNguon,
                        tien_nhap: autoVals.tienNhap,
                        tien_dieu_chinh: 0,
                        ly_do_dieu_chinh: '',
                        thanh_tien: Math.max(0, autoThanhTien),
                        nguon_cap_nhat: 'csdl_tu_dong',
                        duoc_chon: reqDuocChon,
                        ghi_chu: ghi_chu !== undefined ? ghi_chu : ct.ghi_chu,
                    },
                    { transaction: t }
                );
            }
            await recalculateKyTotals(ky.id, t, nn.id);
            await t.commit();
            return res.json({ ok: true, data: ct });
        }

        const finalThanhTien = Math.max(0, thanhTien);
        const cleanNote = ghi_chu !== undefined ? String(ghi_chu || '').trim() : (ct?.ghi_chu || '');
        const isDirectEdit = isDirectCategory(dm || { loai_tinh: loaiTinh });

        // Khi người dùng xóa về 0đ trên cột nhập trực tiếp (không điều chỉnh, không ghi chú): xóa dòng rác 0đ để CSDL luôn sạch
        if (isDirectEdit && finalThanhTien === 0 && effectiveDieuChinh === 0 && !cleanNote) {
            if (ct) {
                await ct.destroy({ transaction: t });
            }
            await recalculateKyTotals(ky.id, t, nn.id);
            await t.commit();
            return res.json({ ok: true, data: null });
        }

        if (ct) {
            await ct.update(
                {
                    loai_tinh: loaiTinh,
                    tan_suat: tan_suat !== undefined ? tan_suat : (ct.tan_suat || dm?.tan_suat || 'dinh_ky'),
                    so_ngay: isDirectEdit ? 0 : effectiveSoNgay,
                    don_gia: isDirectEdit ? 0 : effectiveDonGia,
                    tien_nguon: isDirectEdit ? 0 : effectiveTienNguon,
                    tien_nhap: (loaiTinh === 'so_ngay_don_gia' || loaiTinh === 'ngay_don_gia') ? 0 : effectiveTienNhap,
                    tien_dieu_chinh: effectiveDieuChinh,
                    ly_do_dieu_chinh: ly_do_dieu_chinh !== undefined ? ly_do_dieu_chinh : ct.ly_do_dieu_chinh,
                    thanh_tien: finalThanhTien,
                    nguon_cap_nhat: 'manual',
                    duoc_chon: reqDuocChon,
                    ghi_chu: cleanNote,
                },
                { transaction: t }
            );
        } else {
            ct = await KeToanChiTietKhoanChi.create(
                {
                    nguoi_nhan_id: nn.id,
                    ky_id: ky.id,
                    khoan_chi_id: dm?.id || null,
                    ma_khoan_chi: targetMaKhoanChi,
                    loai_tinh: loaiTinh,
                    tan_suat: tan_suat || dm?.tan_suat || 'dinh_ky',
                    so_ngay: isDirectEdit ? 0 : effectiveSoNgay,
                    don_gia: isDirectEdit ? 0 : effectiveDonGia,
                    tien_nguon: 0,
                    tien_nhap: effectiveTienNhap,
                    tien_dieu_chinh: effectiveDieuChinh,
                    ly_do_dieu_chinh: ly_do_dieu_chinh || '',
                    thanh_tien: Math.max(0, thanhTien),
                    nguon_cap_nhat: 'manual',
                    duoc_chon: reqDuocChon,
                    ghi_chu: ghi_chu || '',
                },
                { transaction: t }
            );
        }

        await recalculateKyTotals(ky.id, t, nn.id);
        await t.commit();

        return res.json({ ok: true, data: ct });
    } catch (err) {
        await t.rollback();
        return res.status(500).json({ ok: false, error: err.message });
    }
};

// PUT /api/ketoan/ky-tong-hop/:id/chi-tiet-khoan
router.put('/ky-tong-hop/:id/chi-tiet-khoan', ketoanOrAdmin, handleUpdateChiTietKhoan);

// POST /api/ketoan/ky-tong-hop/:id/nguoi-nhan/:nguoiNhanId/khoan-chi/:maKhoanChi/update
router.post(
    '/ky-tong-hop/:id/nguoi-nhan/:nguoiNhanId/khoan-chi/:maKhoanChi/update',
    ketoanOrAdmin,
    handleUpdateChiTietKhoan
);

// PATCH / PUT /api/ketoan/ky-tong-hop/:id/chi-tiet-khoan/toggle-chon
// Tích chọn / bỏ chọn 1 ô khoản chi cụ thể của 1 người (bỏ chọn => không tính vào Tổng cộng, In, Excel/PDF, Chốt kỳ)
const handleToggleChiTietChon = async (req, res) => {
    const t = await sequelize.transaction();
    try {
        const ky = await KeToanKyTongHop.findByPk(req.params.id, { transaction: t });
        if (!ky) {
            await t.rollback();
            return res.status(404).json({ ok: false, error: 'Không tìm thấy kỳ tổng hợp' });
        }
        const isSuperAdmin = isSuperAdminUser(req);
        if (ky.trang_thai === 'da_chot' && !isSuperAdmin) {
            await t.rollback();
            return res.status(400).json({ ok: false, error: 'Kỳ đã chốt, chỉ Quản trị viên cấp cao mới có quyền thay đổi' });
        }

        const { nguoi_nhan_id, ma_khoan_chi, duoc_chon } = req.body;
        if (!nguoi_nhan_id || !ma_khoan_chi) {
            await t.rollback();
            return res.status(400).json({ ok: false, error: 'Thiếu thông tin người nhận hoặc mã khoản chi' });
        }

        const ct = await KeToanChiTietKhoanChi.findOne({
            where: { nguoi_nhan_id, ky_id: ky.id, ma_khoan_chi },
            transaction: t,
        });
        if (!ct) {
            await t.rollback();
            return res.status(404).json({ ok: false, error: 'Không tìm thấy khoản chi cần cập nhật' });
        }

        const nextChon = duoc_chon !== undefined ? Boolean(duoc_chon) : ct.duoc_chon === false;
        await ct.update({ duoc_chon: nextChon, nguon_cap_nhat: 'manual' }, { transaction: t });
        await recalculateKyTotals(ky.id, t, nguoi_nhan_id);
        await t.commit();

        return res.json({ ok: true, data: ct });
    } catch (err) {
        await t.rollback();
        return res.status(500).json({ ok: false, error: err.message });
    }
};

router.patch('/ky-tong-hop/:id/chi-tiet-khoan/toggle-chon', ketoanOrAdmin, handleToggleChiTietChon);
router.put('/ky-tong-hop/:id/chi-tiet-khoan/toggle-chon', ketoanOrAdmin, handleToggleChiTietChon);

// POST /api/ketoan/ky-tong-hop/:id/sao-chep
// Sao chép từ kỳ trước: chọn kỳ nguồn, chọn người nhận, chọn khoản chi (bỏ qua khoản chi 1 lần đã chi)
router.post('/ky-tong-hop/:id/sao-chep', ketoanOrAdmin, async (req, res) => {
    const t = await sequelize.transaction();
    try {
        const ky = await KeToanKyTongHop.findByPk(req.params.id, { transaction: t });
        if (!ky) {
            await t.rollback();
            return res.status(404).json({ ok: false, error: 'Không tìm thấy kỳ hiện tại' });
        }
        if (ky.trang_thai === 'da_chot') {
            await t.rollback();
            return res.status(400).json({ ok: false, error: 'Kỳ đã chốt, không thể sao chép đè' });
        }

        const { ky_nguon_id, danh_sach_nhan_su_ids, danh_sach_ma_khoan_chi } = req.body;
        if (!ky_nguon_id) {
            await t.rollback();
            return res.status(400).json({ ok: false, error: 'Vui lòng chọn kỳ nguồn để sao chép' });
        }

        const kyNguon = await KeToanKyTongHop.findByPk(ky_nguon_id, {
            include: [
                {
                    model: KeToanNguoiNhan,
                    as: 'danh_sach_nguoi_nhan',
                    include: [{ model: KeToanChiTietKhoanChi, as: 'chi_tiet_khoan_chi' }],
                },
            ],
            transaction: t,
        });
        if (!kyNguon) {
            await t.rollback();
            return res.status(404).json({ ok: false, error: 'Không tìm thấy kỳ nguồn' });
        }

        // Danh mục khoản chi hiện tại để kiểm tra tần suất
        const dmList = await KeToanDanhMucKhoanChi.findAll({ transaction: t });
        const dmMap = {};
        dmList.forEach((d) => (dmMap[d.ma_khoan_chi] = d));

        let copyCount = 0;
        const selectedNhanSuSet = Array.isArray(danh_sach_nhan_su_ids) && danh_sach_nhan_su_ids.length > 0
            ? new Set(danh_sach_nhan_su_ids.map(String))
            : null;
        const selectedKhoanChiSet = Array.isArray(danh_sach_ma_khoan_chi) && danh_sach_ma_khoan_chi.length > 0
            ? new Set(danh_sach_ma_khoan_chi)
            : null;

        for (const srcNn of kyNguon.danh_sach_nguoi_nhan || []) {
            const matchId = srcNn.nhan_su_id ? String(srcNn.nhan_su_id) : srcNn.ho_ten;
            if (selectedNhanSuSet && !selectedNhanSuSet.has(matchId)) continue;

            // Tìm hoặc tạo người nhận trong kỳ đích
            let destNn = await KeToanNguoiNhan.findOne({
                where: {
                    ky_id: ky.id,
                    [Op.or]: [
                        ...(srcNn.nhan_su_id ? [{ nhan_su_id: srcNn.nhan_su_id }] : []),
                        { ho_ten: srcNn.ho_ten },
                    ],
                },
                transaction: t,
            });

            if (!destNn) {
                destNn = await KeToanNguoiNhan.create(
                    {
                        ky_id: ky.id,
                        nhan_su_id: srcNn.nhan_su_id,
                        ma_dinh_danh: srcNn.ma_dinh_danh,
                        ho_ten: srcNn.ho_ten,
                        so_tai_khoan: srcNn.so_tai_khoan,
                        tong_tien: 0,
                        da_thanh_toan: 0,
                        trang_thai_tt: 'chua_chi',
                        ghi_chu: srcNn.ghi_chu,
                    },
                    { transaction: t }
                );
            }

            // Sao chép các khoản chi
            for (const srcCt of srcNn.chi_tiet_khoan_chi || []) {
                if (selectedKhoanChiSet && !selectedKhoanChiSet.has(srcCt.ma_khoan_chi)) continue;

                const dm = dmMap[srcCt.ma_khoan_chi];
                const effectiveSrcTanSuat = srcCt.tan_suat || dm?.tan_suat || 'dinh_ky';
                // Khoản chi 1 lần / phát sinh đã chi trong kỳ trước: vẫn sao chép để hiển thị đối chiếu nhưng đặt duoc_chon = false (không tính tiền)
                if (effectiveSrcTanSuat === 'mot_lan' || effectiveSrcTanSuat === '1_lan' || effectiveSrcTanSuat === 'phat_sinh') {
                    const prevOneTimeAmt = parseFloat(srcCt.tien_nhap) || parseFloat(srcCt.thanh_tien) || 0;
                    const normTanSuat = effectiveSrcTanSuat === '1_lan' ? 'mot_lan' : effectiveSrcTanSuat;
                    let destCt = await KeToanChiTietKhoanChi.findOne({
                        where: { nguoi_nhan_id: destNn.id, ma_khoan_chi: srcCt.ma_khoan_chi },
                        transaction: t,
                    });
                    if (destCt) {
                        await destCt.update(
                            {
                                tien_nhap: prevOneTimeAmt,
                                tien_dieu_chinh: 0,
                                thanh_tien: prevOneTimeAmt,
                                duoc_chon: false,
                                tan_suat: normTanSuat,
                                nguon_cap_nhat: 'ke_thua_mot_lan',
                                ghi_chu: srcCt.ghi_chu || destCt.ghi_chu || '',
                            },
                            { transaction: t }
                        );
                    } else if (prevOneTimeAmt > 0) {
                        await KeToanChiTietKhoanChi.create(
                            {
                                nguoi_nhan_id: destNn.id,
                                ky_id: ky.id,
                                khoan_chi_id: dm?.id || null,
                                ma_khoan_chi: srcCt.ma_khoan_chi,
                                loai_tinh: dm?.loai_tinh || 'truc_tiep',
                                tan_suat: normTanSuat,
                                so_ngay: 0,
                                don_gia: parseFloat(srcCt.don_gia) || parseFloat(dm?.don_gia_mac_dinh) || 0,
                                tien_nguon: 0,
                                tien_nhap: prevOneTimeAmt,
                                tien_dieu_chinh: 0,
                                thanh_tien: prevOneTimeAmt,
                                duoc_chon: false,
                                nguon_cap_nhat: 'ke_thua_mot_lan',
                                ghi_chu: srcCt.ghi_chu || '',
                            },
                            { transaction: t }
                        );
                    }
                    continue;
                }

                // Bỏ qua khoản trực ăn/ngủ nguồn vì sẽ đồng bộ riêng theo kỳ mới
                if (srcCt.loai_tinh === 'nguon_truc_an' || srcCt.loai_tinh === 'nguon_truc_ngu') continue;

                let destCt = await KeToanChiTietKhoanChi.findOne({
                    where: { nguoi_nhan_id: destNn.id, ma_khoan_chi: srcCt.ma_khoan_chi },
                    transaction: t,
                });

                // Quy tắc: Không tự động lấy số ngày kỳ trước làm số ngày đã xác nhận của kỳ mới
                const copySoNgay = 0; // Đặt về 0 để kế toán xác nhận số ngày kỳ mới
                const copyDonGia = parseFloat(srcCt.don_gia) || parseFloat(dm?.don_gia_mac_dinh) || 0;
                const copyTienNhap = parseFloat(srcCt.tien_nhap) || 0;
                const copyThanhTien = dm?.loai_tinh === 'so_ngay_don_gia' ? (copySoNgay * copyDonGia) : copyTienNhap;

                if (destCt) {
                    await destCt.update(
                        {
                            don_gia: copyDonGia,
                            tien_nhap: copyTienNhap,
                            thanh_tien: copyThanhTien,
                            tan_suat: srcCt.tan_suat || 'dinh_ky',
                            nguon_cap_nhat: 'copy_ky_truoc',
                        },
                        { transaction: t }
                    );
                } else {
                    await KeToanChiTietKhoanChi.create(
                        {
                            nguoi_nhan_id: destNn.id,
                            ky_id: ky.id,
                            khoan_chi_id: dm?.id || null,
                            ma_khoan_chi: srcCt.ma_khoan_chi,
                            loai_tinh: dm?.loai_tinh || 'truc_tiep',
                            tan_suat: srcCt.tan_suat || dm?.tan_suat || 'dinh_ky',
                            so_ngay: copySoNgay,
                            don_gia: copyDonGia,
                            tien_nguon: 0,
                            tien_nhap: copyTienNhap,
                            tien_dieu_chinh: 0,
                            thanh_tien: copyThanhTien,
                            nguon_cap_nhat: 'copy_ky_truoc',
                        },
                        { transaction: t }
                    );
                }
            }
            copyCount += 1;
        }

        await recalculateKyTotals(ky.id, t);
        await t.commit();

        await logThietLap('SAO_CHEP_KY', `Sao chép ${copyCount} nhân sự từ kỳ "${kyNguon.ten_ky}" sang kỳ "${ky.ten_ky}"`, req);

        return res.json({ ok: true, message: `Đã sao chép thành công cấu hình của ${copyCount} nhân sự từ kỳ trước.` });
    } catch (err) {
        await t.rollback();
        return res.status(500).json({ ok: false, error: err.message });
    }
});

// GET /api/ketoan/ky-tong-hop/:id/preview-chot - Xem trước số liệu trước khi chốt kỳ
router.get('/ky-tong-hop/:id/preview-chot', ketoanViewOrAdmin, async (req, res) => {
    try {
        const ky = await KeToanKyTongHop.findByPk(req.params.id);
        if (!ky) return res.status(404).json({ ok: false, error: 'Không tìm thấy kỳ tổng hợp' });

        const todayVN = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date());
        const tuNgay = req.query.tu_ngay || ky.tu_ngay;
        const denNgay = req.query.den_ngay || ky.den_ngay || todayVN;

        if (tuNgay > denNgay) {
            return res.status(400).json({ ok: false, error: `Từ ngày (${tuNgay}) không được lớn hơn Đến ngày (${denNgay})` });
        }

        // Ràng buộc: Chưa chốt điểm danh đầy đủ (kể cả hệ thống tự chốt) thì không được chốt kỳ/nguồn
        const chotCheck = await checkAttendanceFinalizedForRange(tuNgay, denNgay, { expandRelatedMonth: true });
        if (!chotCheck.ok) {
            return res.status(400).json({
                ok: false,
                error: chotCheck.error_message,
                unfinalized_summary: chotCheck.summary_by_date,
            });
        }

        const [
            { sortedStaff },
            dmList,
            existingNguoiNhans,
            hasPriorKy,
        ] = await Promise.all([
            fetchAttendanceSourceData(tuNgay, denNgay),
            KeToanDanhMucKhoanChi.findAll({ where: { kich_hoat: true }, order: [['thu_tu_hien_thi', 'ASC']] }),
            KeToanNguoiNhan.findAll({
                where: { ky_id: ky.id },
                include: [{ model: KeToanChiTietKhoanChi, as: 'chi_tiet_khoan_chi' }],
            }),
            hasPriorKeToanKy(ky),
        ]);
        const hasInitializedRows = existingNguoiNhans.length > 0;
        const nnByName = {};
        existingNguoiNhans.forEach((nn) => {
            nnByName[nn.ho_ten.trim().toLowerCase()] = nn;
        });

        const STRICT_LOCKED_COLS = ['truc_phong', 'bt_an', 'gs_an', 'y_te', 'thiet_bi'];

        let tongTien = 0;
        sortedStaff.forEach((p) => {
            const clean = p.ho_ten.trim().toLowerCase();
            const existingNn = nnByName[clean];

            dmList.forEach((col) => {
                let amt = p.amounts[col.ma_khoan_chi] || 0;
                const isStrictLocked = STRICT_LOCKED_COLS.includes(col.ma_khoan_chi);
                const existingCt = existingNn?.chi_tiet_khoan_chi?.find((c) => c.ma_khoan_chi === col.ma_khoan_chi);

                if (isDirectCategory(col) && !existingCt && (hasPriorKy || hasInitializedRows)) {
                    amt = 0;
                } else if (!isStrictLocked && existingCt) {
                    const tienDieuChinh = parseFloat(existingCt.tien_dieu_chinh) || 0;
                    const isAutoDayCol = col.ma_khoan_chi === 'gs_ban_tru' || col.ma_khoan_chi === 'y_te';
                    const shouldPreserveExisting = isAutoDayCol
                        ? (existingCt.nguon_cap_nhat === 'manual' || tienDieuChinh !== 0)
                        : (existingCt.nguon_cap_nhat === 'manual' || tienDieuChinh !== 0 || (existingCt.thanh_tien !== null && existingCt.thanh_tien !== undefined));
                    if (shouldPreserveExisting) {
                        amt = existingCt.thanh_tien !== undefined && existingCt.thanh_tien !== null ? parseFloat(existingCt.thanh_tien) : amt;
                    }
                }
                if (existingCt && existingCt.duoc_chon === false) {
                    amt = 0;
                }
                tongTien += amt;
            });
        });

        const nextStart = addDays(denNgay, 1);

        return res.json({
            ok: true,
            data: {
                tu_ngay: tuNgay,
                den_ngay: denNgay,
                tong_so_nguoi: sortedStaff.length,
                tong_tien: tongTien,
                ngay_ke_tiep: nextStart,
            },
        });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err.message });
    }
});

// POST /api/ketoan/ky-tong-hop/:id/chot & /chot-ky
const handleChotKy = async (req, res) => {
    try {
        const ky = await KeToanKyTongHop.findByPk(req.params.id);
        if (!ky) return res.status(404).json({ ok: false, error: 'Không tìm thấy kỳ tổng hợp' });
        if (ky.trang_thai === 'da_chot') {
            return res.status(400).json({ ok: false, error: 'Kỳ này đã được chốt trước đó' });
        }

        const todayVN = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date());
        const tuNgayChot = req.body?.tu_ngay || ky.tu_ngay;
        const denNgayChot = req.body?.den_ngay || ky.den_ngay;

        if (tuNgayChot > denNgayChot) {
            return res.status(400).json({ ok: false, error: `Từ ngày (${tuNgayChot}) không được lớn hơn Đến ngày (${denNgayChot})` });
        }

        // Ràng buộc: Chưa chốt điểm danh đầy đủ (kể cả hệ thống tự chốt) thì không được chốt kỳ/nguồn
        const chotCheck = await checkAttendanceFinalizedForRange(tuNgayChot, denNgayChot, { expandRelatedMonth: true });
        if (!chotCheck.ok) {
            return res.status(400).json({
                ok: false,
                error: chotCheck.error_message,
                unfinalized_summary: chotCheck.summary_by_date,
            });
        }

        // Kiểm tra không bị chồng lấn với các kỳ khác đã chốt trong quá khứ
        const overlap = await KeToanKyTongHop.findOne({
            where: {
                id: { [Op.ne]: ky.id },
                trang_thai: 'da_chot',
                [Op.and]: [
                    { tu_ngay: { [Op.lte]: denNgayChot } },
                    sequelize.where(
                        sequelize.fn('COALESCE', sequelize.col('den_ngay'), '9999-12-31'),
                        { [Op.gte]: tuNgayChot }
                    )
                ]
            }
        });
        if (overlap) {
            return res.status(400).json({
                ok: false,
                error: `Khoảng ngày (${tuNgayChot} đến ${denNgayChot}) bị chồng lấn với kỳ đã chốt "${overlap.ten_ky}" (${overlap.tu_ngay} đến ${overlap.den_ngay}). Kỳ sau phải bắt đầu từ ngày mới!`
            });
        }

        // Cập nhật cả tu_ngay và den_ngay nếu người dùng điều chỉnh
        await ky.update({ tu_ngay: tuNgayChot, den_ngay: denNgayChot });

        // 1. Lấy snapshot toàn bộ cấu hình cột và đơn giá tại thời điểm chốt
        const dmList = await KeToanDanhMucKhoanChi.findAll({
            where: { kich_hoat: true },
            order: [['thu_tu_hien_thi', 'ASC']],
        });
        const snapshotCauHinh = dmList.map((d) => ({
            id: d.id,
            ma_khoan_chi: d.ma_khoan_chi,
            ten_khoan_chi: d.ten_khoan_chi,
            loai_tinh: d.loai_tinh,
            don_gia_mac_dinh: parseFloat(d.don_gia_mac_dinh) || 0,
            tan_suat: d.tan_suat,
            thu_tu_hien_thi: d.thu_tu_hien_thi,
        }));

        // 2. Tính toán và lưu snapshot dữ liệu người nhận và chi tiết khoản chi vào CSDL
        const [
            { sortedStaff, soNgayBanTru, soNgayYTe, soNgayThietBi, soNgayGsPhong, soNgayGsVinh },
            hasPriorKy,
            existingNnCount,
        ] = await Promise.all([
            fetchAttendanceSourceData(tuNgayChot, denNgayChot),
            hasPriorKeToanKy(ky),
            KeToanNguoiNhan.count({ where: { ky_id: ky.id } }),
        ]);
        const hasInitializedRows = existingNnCount > 0;
        let totalAll = 0;

        for (let idx = 0; idx < sortedStaff.length; idx++) {
            const p = sortedStaff[idx];
            let [nn] = await KeToanNguoiNhan.findOrCreate({
                where: { ky_id: ky.id, ho_ten: p.ho_ten },
                defaults: {
                    ky_id: ky.id,
                    stt: idx + 1,
                    nhan_su_id: p.nhan_su_id || null,
                    ma_dinh_danh: p.nhan_su_id ? `GV${p.nhan_su_id}` : `EXT_${idx + 1}`,
                    ho_ten: p.ho_ten,
                    so_tai_khoan: p.so_tai_khoan || '',
                    tong_tien: 0,
                    da_thanh_toan: 0,
                    trang_thai_tt: 'chua_chi',
                },
            });

            const cleanName = p.ho_ten.trim().toLowerCase();
            const isMaiQuynhChau = isMaiQuynhChauName(cleanName);
            const isNhatTan = isTranNhatTanName(cleanName);

            let rowTotal = 0;
            for (const col of dmList) {
                const isStrictLocked = ['truc_phong', 'bt_an', 'gs_an', 'y_te', 'thiet_bi'].includes(col.ma_khoan_chi);

                let amt = p.amounts[col.ma_khoan_chi] || 0;
                let soNgay = 0;
                if (col.ma_khoan_chi === 'truc_phong') {
                    soNgay = p.counts.so_ca_ngu || 0;
                } else if (col.ma_khoan_chi === 'bt_an') {
                    soNgay = isMaiQuynhChau ? (p.counts.so_ngay_y_te ?? soNgayYTe ?? 0) : (p.counts.so_ca_an || 0);
                } else if (col.ma_khoan_chi === 'gs_an') {
                    soNgay = isMaiQuynhChau ? (soNgayBanTru || 0) : (p.counts.so_ca_gs_an || 0);
                } else if (col.ma_khoan_chi === 'thiet_bi') {
                    soNgay = isNhatTan ? (p.counts.so_ngay_thiet_bi ?? soNgayThietBi ?? 0) : 0;
                } else if (col.ma_khoan_chi === 'y_te') {
                    soNgay = isMaiQuynhChau ? (p.counts.so_ngay_y_te ?? soNgayYTe ?? 0) : 0;
                } else if (col.ma_khoan_chi === 'gs_ban_tru') {
                    soNgay = isHuynhDucVinhName(cleanName)
                        ? soNgayGsVinh
                        : (isVuQuocPhongName(cleanName) ? soNgayGsPhong : 0);
                }
                let donGia = col.don_gia_mac_dinh;
                let tienNhap = 0;
                let tienDieuChinh = 0;
                let lyDoDieuChinh = '';
                let tanSuat = col.tan_suat || 'dinh_ky';

                const existingCt = await KeToanChiTietKhoanChi.findOne({
                    where: { nguoi_nhan_id: nn.id, ma_khoan_chi: col.ma_khoan_chi },
                });
                let sourceAmtForCol = p.amounts[col.ma_khoan_chi] || 0;

                if (isDirectCategory(col) && !existingCt && (hasPriorKy || hasInitializedRows)) {
                    amt = 0;
                    sourceAmtForCol = 0;
                } else if (!isStrictLocked && existingCt) {
                    tienNhap = parseFloat(existingCt.tien_nhap) || 0;
                    tienDieuChinh = parseFloat(existingCt.tien_dieu_chinh) || 0;
                    lyDoDieuChinh = existingCt.ly_do_dieu_chinh || '';
                    tanSuat = existingCt.tan_suat || tanSuat;

                    const isAutoDayCol = col.ma_khoan_chi === 'gs_ban_tru' || col.ma_khoan_chi === 'y_te' || col.ma_khoan_chi === 'thiet_bi';
                    const shouldPreserveExisting = isAutoDayCol
                        ? (existingCt.nguon_cap_nhat === 'manual' || tienDieuChinh !== 0)
                        : (existingCt.nguon_cap_nhat === 'manual' || tienDieuChinh !== 0 || (existingCt.thanh_tien !== null && existingCt.thanh_tien !== undefined));

                    if (shouldPreserveExisting) {
                        amt = existingCt.thanh_tien !== undefined && existingCt.thanh_tien !== null ? parseFloat(existingCt.thanh_tien) : amt;
                        soNgay = existingCt.so_ngay !== undefined && existingCt.so_ngay !== null ? parseFloat(existingCt.so_ngay) : soNgay;
                        donGia = existingCt.don_gia !== undefined && existingCt.don_gia !== null ? parseFloat(existingCt.don_gia) : donGia;
                    }
                }

                const isCellSelected = existingCt ? existingCt.duoc_chon !== false : true;
                const effectiveRowAmt = isCellSelected ? amt : 0;
                rowTotal += effectiveRowAmt;

                if (existingCt) {
                    await existingCt.update({
                        so_ngay: soNgay,
                        don_gia: donGia,
                        tien_nguon: sourceAmtForCol,
                        tien_nhap: tienNhap,
                        tien_dieu_chinh: tienDieuChinh,
                        ly_do_dieu_chinh: lyDoDieuChinh,
                        thanh_tien: amt,
                        duoc_chon: isCellSelected,
                        tan_suat: tanSuat,
                        ghi_chu: existingCt.ghi_chu || '',
                    });
                } else {
                    await KeToanChiTietKhoanChi.create({
                        nguoi_nhan_id: nn.id,
                        ky_id: ky.id,
                        khoan_chi_id: col.id || null,
                        ma_khoan_chi: col.ma_khoan_chi,
                        ten_khoan_chi: col.ten_khoan_chi,
                        loai_tinh: col.loai_tinh,
                        so_ngay: soNgay,
                        don_gia: donGia,
                        tien_nguon: sourceAmtForCol,
                        tien_nhap: tienNhap,
                        tien_dieu_chinh: tienDieuChinh,
                        ly_do_dieu_chinh: lyDoDieuChinh,
                        thanh_tien: amt,
                        duoc_chon: true,
                        tan_suat: tanSuat,
                        ghi_chu: existingCt?.ghi_chu || '',
                    });
                }
            }

            await nn.update({
                stt: idx + 1,
                tong_tien: rowTotal,
                so_tai_khoan: nn.so_tai_khoan || p.so_tai_khoan || '',
                ghi_chu: nn.ghi_chu || '',
            });
            totalAll += rowTotal;
        }

        const user = req.user || {};
        await ky.update({
            trang_thai: 'da_chot',
            ngay_chot: new Date(),
            ngay_lap: denNgayChot, // Ngày lập là ngày cuối cùng của kỳ chốt sổ
            nguoi_chot_id: user.id || null,
            nguoi_chot_ten: user.fullname || user.username || 'Kế toán',
            tong_so_nguoi: sortedStaff.length,
            tong_tien: totalAll,
            snapshot_cau_hinh: snapshotCauHinh,
        });

        // 3. ĐỒNG BỘ CHỐT KỲ TRỰC PHẦN BÁO CÁO (KyTrucGV)
        let kyTruc;
        try {
            kyTruc = await KyTrucGV.findOne({
                where: {
                    [Op.or]: [
                        { tu_ngay: ky.tu_ngay },
                        { trang_thai: 'dang_dien_ra' },
                    ],
                },
                order: [['id', 'DESC']],
            });
            if (kyTruc && kyTruc.trang_thai === 'dang_dien_ra') {
                await kyTruc.update({
                    tu_ngay: tuNgayChot,
                    den_ngay: denNgayChot,
                    trang_thai: 'da_chot',
                    ngay_chot: new Date(),
                    nguoi_chot_id: user.id || null,
                    nguoi_chot_ten: user.fullname || user.username || 'Kế toán',
                    tong_tien: totalAll,
                });
            }
        } catch (syncErr) {
            console.warn('Lỗi đồng bộ KyTrucGV khi chốt kỳ kế toán:', syncErr.message);
        }

        // 4. TỰ ĐỘNG TẠO KỲ MỚI BẮT ĐẦU TỪ NGÀY MỚI (denNgayChot + 1), KHÔNG CHỒNG LÊN KỲ TRƯỚC
        const nextStart = addDays(denNgayChot, 1);
        let nextKy = null;
        try {
            const existingNextKy = await KeToanKyTongHop.findOne({
                where: { tu_ngay: nextStart },
            });
            if (!existingNextKy) {
                const nextKyName = 'Kỳ hệ thống';
                nextKy = await KeToanKyTongHop.create({
                    ten_ky: nextKyName,
                    tu_ngay: nextStart,
                    den_ngay: todayVN > nextStart ? todayVN : nextStart,
                    ngay_lap: todayVN,
                    trang_thai: 'dang_dien_ra',
                    ghi_chu: `Kỳ kế tiếp sau khi chốt ${ky.ten_ky} (bắt đầu từ ${nextStart})`,
                    created_by_id: user.id || null,
                    created_by_name: user.fullname || user.username || 'Kế toán',
                });
                await ensureKyDataFromDb(nextKy);
            }

            const existingNextKyTruc = await KyTrucGV.findOne({
                where: { tu_ngay: nextStart },
            });
            if (!existingNextKyTruc) {
                const kyTrucCount = await KyTrucGV.count();
                await KyTrucGV.create({
                    ten_ky: `Kỳ ${kyTrucCount + 1}`,
                    tu_ngay: nextStart,
                    den_ngay: todayVN > nextStart ? todayVN : null,
                    trang_thai: 'dang_dien_ra',
                    nam_hoc: kyTruc?.nam_hoc || '2026-2027',
                });
            }
        } catch (createErr) {
            console.warn('Lỗi tự động tạo kỳ mới sau khi chốt:', createErr.message);
        }

        await logThietLap(
            'CHOT_KY',
            `Chốt kỳ tổng hợp "${ky.ten_ky}" (Khoảng ngày: ${ky.tu_ngay} → ${denNgayChot}, Tổng số người: ${sortedStaff.length}, Tổng tiền: ${totalAll.toLocaleString('vi-VN')}đ) - Đồng bộ phần Báo cáo. Đã tự động tạo kỳ mới bắt đầu từ ${nextStart}.`,
            req
        );

        return res.json({
            ok: true,
            message: `Đã chốt kỳ thành công đến ngày ${denNgayChot}. Kỳ mới đã được tự động tạo bắt đầu từ ngày ${nextStart} và đồng bộ với Báo cáo.`,
            data: ky,
            new_ky: nextKy,
            next_start: nextStart,
        });
    } catch (err) {
        console.error('Lỗi chốt kỳ:', err);
        return res.status(500).json({ ok: false, error: err.message });
    }
};

router.post('/ky-tong-hop/:id/chot-ky', ketoanOrAdmin, handleChotKy);
router.post('/ky-tong-hop/:id/chot', ketoanOrAdmin, handleChotKy);

// POST /api/ketoan/ky-tong-hop/:id/mo-lai & /mo-lai-ky
const handleMoLaiKy = async (req, res) => {
    try {
        const ky = await KeToanKyTongHop.findByPk(req.params.id);
        if (!ky) return res.status(404).json({ ok: false, error: 'Không tìm thấy kỳ tổng hợp' });

        if (!isSuperAdminUser(req)) {
            return res.status(403).json({
                ok: false,
                error: 'Kỳ đã chốt sổ kế toán. Chỉ Quản trị viên cấp cao (Super Admin) mới có quyền can thiệp mở lại.',
            });
        }

        await ky.update({
            trang_thai: 'dang_dien_ra',
            ngay_chot: null,
            nguoi_chot_id: null,
            nguoi_chot_ten: null,
        });

        try {
            const kyTruc = await KyTrucGV.findOne({
                where: { tu_ngay: ky.tu_ngay },
            });
            if (kyTruc && kyTruc.trang_thai === 'da_chot') {
                await kyTruc.update({ trang_thai: 'dang_dien_ra', ngay_chot: null, nguoi_chot_id: null });
            }
        } catch (syncErr) {
            console.warn('Lỗi đồng bộ KyTrucGV khi mở lại kỳ:', syncErr.message);
        }

        await syncKyTrucFromKeToan();
        await logThietLap('MO_LAI_KY', `Super Admin mở lại kỳ tổng hợp "${ky.ten_ky}" (ID: ${ky.id})`, req);
        return res.json({
            ok: true,
            message: `Đã mở lại kỳ "${ky.ten_ky}" thành công. Bây giờ kế toán có thể chỉnh sửa số liệu.`,
            data: ky,
        });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err.message });
    }
};

router.post('/ky-tong-hop/:id/mo-lai-ky', ketoanOrAdmin, handleMoLaiKy);
router.post('/ky-tong-hop/:id/mo-lai', ketoanOrAdmin, handleMoLaiKy);

// POST /api/ketoan/ky-tong-hop/:id/thanh-toan
// Ghi nhận thanh toán: thanh toán toàn bộ cho danh sách người nhận hoặc thanh toán một phần
router.post('/ky-tong-hop/:id/thanh-toan', ketoanOrAdmin, async (req, res) => {
    const t = await sequelize.transaction();
    try {
        const ky = await KeToanKyTongHop.findByPk(req.params.id, { transaction: t });
        if (!ky) {
            await t.rollback();
            return res.status(404).json({ ok: false, error: 'Không tìm thấy kỳ tổng hợp' });
        }

        const { payments, ngay_chi, hinh_thuc, so_chung_tu, ghi_chu } = req.body;
        if (!Array.isArray(payments) || payments.length === 0) {
            await t.rollback();
            return res.status(400).json({ ok: false, error: 'Vui lòng chọn ít nhất một người nhận để thanh toán' });
        }

        const user = req.user || {};
        const paymentDate = ngay_chi || new Date().toISOString().split('T')[0];
        let totalPaidThisBatch = 0;

        for (const p of payments) {
            const nn = await KeToanNguoiNhan.findOne({
                where: { id: p.nguoi_nhan_id, ky_id: ky.id },
                transaction: t,
            });
            if (!nn) continue;

            const tongTien = parseFloat(nn.tong_tien) || 0;
            const daChi = parseFloat(nn.da_thanh_toan) || 0;
            const conLai = Math.max(0, tongTien - daChi);

            const amountToPay = p.so_tien !== undefined ? parseFloat(p.so_tien) : conLai;
            if (amountToPay <= 0) continue;

            // Kiểm soát không cho thanh toán vượt số tiền còn lại
            if (amountToPay > conLai + 0.01) {
                await t.rollback();
                return res.status(400).json({
                    ok: false,
                    error: `Số tiền chi cho ${nn.ho_ten} (${amountToPay.toLocaleString('vi-VN')}đ) vượt quá số tiền còn phải chi (${conLai.toLocaleString('vi-VN')}đ)`,
                });
            }

            await KeToanThanhToanChiTiet.create(
                {
                    ky_id: ky.id,
                    nguoi_nhan_id: nn.id,
                    so_tien: amountToPay,
                    ngay_chi: paymentDate,
                    hinh_thuc: hinh_thuc || 'chuyen_khoan',
                    so_chung_tu: so_chung_tu ? so_chung_tu.trim() : (p.so_chung_tu || ''),
                    nguoi_thao_tac_id: user.id || null,
                    nguoi_thao_tac_ten: user.fullname || user.username || 'Kế toán',
                    ghi_chu: ghi_chu || p.ghi_chu || '',
                },
                { transaction: t }
            );

            const newDaChi = daChi + amountToPay;
            const newTrangThai = newDaChi >= tongTien ? 'da_chi_du' : 'chi_mot_phan';
            await nn.update(
                {
                    da_thanh_toan: newDaChi,
                    trang_thai_tt: newTrangThai,
                },
                { transaction: t }
            );

            totalPaidThisBatch += amountToPay;
        }

        await recalculateKyTotals(ky.id, t);
        await t.commit();

        await logThietLap(
            'THANH_TOAN',
            `Thanh toán ${totalPaidThisBatch.toLocaleString('vi-VN')}đ cho ${payments.length} người nhận trong kỳ "${ky.ten_ky}" (Số chứng từ: ${so_chung_tu || '—'})`,
            req
        );

        return res.json({
            ok: true,
            message: `Đã ghi nhận thanh toán thành công cho ${payments.length} người nhận với tổng số tiền ${totalPaidThisBatch.toLocaleString('vi-VN')}đ.`,
        });
    } catch (err) {
        await t.rollback();
        return res.status(500).json({ ok: false, error: err.message });
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. XUẤT BÁO CÁO EXCEL CHUẨN SHEET 1
// ─────────────────────────────────────────────────────────────────────────────

// Helper đọc số thành chữ tiếng Việt
function docSoThanhChu(soTien) {
    if (!soTien || isNaN(soTien)) return 'Không đồng';
    const ChuSo = ['không', 'một', 'hai', 'ba', 'bốn', 'năm', 'sáu', 'bảy', 'tám', 'chín'];
    const Tien = ['', 'nghìn', 'triệu', 'tỷ', 'nghìn tỷ', 'triệu tỷ'];

    let str = Math.round(Number(soTien)).toString();
    let len = str.length;
    if (len === 0 || str === '0') return 'Không đồng';

    function docSo3ChuSo(baso) {
        let tram = Math.floor(baso / 100);
        let chuc = Math.floor((baso % 100) / 10);
        let donvi = baso % 10;
        let ketqua = '';

        if (tram !== 0) {
            ketqua += ChuSo[tram] + ' trăm ';
            if (chuc === 0 && donvi !== 0) ketqua += 'lẻ ';
        }
        if (chuc !== 0 && chuc !== 1) {
            ketqua += ChuSo[chuc] + ' mươi';
            if (chuc === 0 && donvi !== 0) ketqua += ' linh ';
        }
        if (chuc === 1) ketqua += 'mười';

        switch (donvi) {
            case 1:
                ketqua += chuc > 1 ? ' mốt' : ' một';
                break;
            case 5:
                ketqua += chuc > 0 ? ' lăm' : ' năm';
                break;
            default:
                if (donvi !== 0) ketqua += ' ' + ChuSo[donvi];
                break;
        }
        return ketqua.trim();
    }

    let i = 0;
    let result = '';
    while (len > 0) {
        let n = len > 3 ? 3 : len;
        let baso = parseInt(str.substring(len - n, len), 10);
        len -= n;
        if (baso > 0) {
            let s = docSo3ChuSo(baso);
            result = s + ' ' + Tien[i] + ' ' + result;
        }
        i++;
    }
    result = result.trim();
    return result.charAt(0).toUpperCase() + result.slice(1) + ' đồng.';
}

// GET /api/ketoan/ky-tong-hop/:id/export-excel
router.get('/ky-tong-hop/:id/export-excel', ketoanOrAdmin, async (req, res) => {
    try {
        const ky = await KeToanKyTongHop.findByPk(req.params.id);
        if (!ky) return res.status(404).json({ ok: false, error: 'Không tìm thấy kỳ tổng hợp' });

        // Xác định cấu hình danh mục cột khoản chi
        const dm = await KeToanDanhMucKhoanChi.findAll({
            where: { kich_hoat: true },
            order: [['thu_tu_hien_thi', 'ASC'], ['id', 'ASC']],
        });
        const allDanhMucColumns = dm.map((c) => ({
            id: c.id,
            ma_khoan_chi: c.ma_khoan_chi,
            ten_khoan_chi: c.ten_khoan_chi,
            loai_tinh: c.loai_tinh,
            don_gia_mac_dinh: parseFloat(c.don_gia_mac_dinh) || 0,
            tan_suat: c.tan_suat,
            thu_tu_hien_thi: c.thu_tu_hien_thi,
        }));

        if (ky.trang_thai !== 'da_chot') {
            const chotCheck = await checkAttendanceFinalizedForRange(ky.tu_ngay, ky.den_ngay);
            if (!chotCheck.ok) {
                return res.status(400).json({
                    ok: false,
                    error: chotCheck.error_message,
                    max_allowed_date: chotCheck.max_allowed_date,
                    unfinalized_summary: chotCheck.summary_by_date,
                });
            }
            await ensureKyDataFromDb(ky);
        }
        const nguoiNhans = await KeToanNguoiNhan.findAll({
            where: { ky_id: ky.id },
            order: [['stt', 'ASC'], ['id', 'ASC']],
            include: [{ model: KeToanChiTietKhoanChi, as: 'chi_tiet_khoan_chi' }],
        });
        const exportRows = nguoiNhans.map((nn, idx) => {
            const ctMap = {};
            let rowTotal = 0;
            (nn.chi_tiet_khoan_chi || []).forEach((c) => {
                const val = c.duoc_chon === false ? 0 : (parseFloat(c.thanh_tien) || 0);
                ctMap[c.ma_khoan_chi] = val;
                rowTotal += val;
            });
            const stk = (nn.so_tai_khoan && String(nn.so_tai_khoan).trim() !== '-' && String(nn.so_tai_khoan).trim() !== '—') ? String(nn.so_tai_khoan).trim() : '';
            const gc = (nn.ghi_chu && String(nn.ghi_chu).trim() !== '-' && String(nn.ghi_chu).trim() !== '—') ? String(nn.ghi_chu).trim() : '';
            return {
                stt: idx + 1,
                ho_ten: nn.ho_ten,
                ctMap,
                rowTotal,
                so_tai_khoan: stk,
                ghi_chu: gc,
            };
        });

        // Chỉ xuất các cột khoản chi có giá trị phát sinh > 0 trong kỳ (fallback giữ tất cả nếu cả kỳ bằng 0)
        const nonEmptyDanhMucCols = allDanhMucColumns.filter((col) =>
            exportRows.some((r) => (r.ctMap[col.ma_khoan_chi] || 0) > 0)
        );
        const danhMucColumns = nonEmptyDanhMucCols.length > 0 ? nonEmptyDanhMucCols : allDanhMucColumns;

        const { resolveSchoolInfoForDate } = require('../utils/schoolInfo');
        const cauHinh = await CauHinhHeThong.findOne();
        const schoolInfo = resolveSchoolInfoForDate(cauHinh, ky.den_ngay || ky.tu_ngay);
        const keToanUser = await StaffUser.findOne({ where: { role: 'ke_toan', is_active: true } });

        const wb = new ExcelJS.Workbook();
        wb.creator = 'QL Bán Trú';
        wb.lastModifiedBy = req.user?.fullname || 'Kế toán';
        wb.created = new Date();
        const cleanSheetName = ky.ten_ky ? ky.ten_ky.substring(0, 30).replace(/[:\\\/\?\*\[\]]/g, '') : 'TH T012026';
        const ws = wb.addWorksheet(cleanSheetName, {
            pageSetup: {
                orientation: 'landscape',
                paperSize: 9,
                fitToPage: true,
                fitToWidth: 1,
                fitToHeight: exportRows.length <= 32 ? 1 : 0,
                blackAndWhite: true,
                margins: { left: 0.25, right: 0.25, top: 0.3, bottom: 0.3, header: 0.15, footer: 0.15 },
            },
        });

        const formatDMY = (dStr) => {
            if (!dStr) return '';
            const parts = String(dStr).split('-');
            if (parts.length === 3) return `${parts[2]}/${parts[1]}/${parts[0]}`;
            return dStr;
        };
        const namHoc = cauHinh?.nam_hoc || (ky.tu_ngay ? `${ky.tu_ngay.split('-')[0]}-${parseInt(ky.tu_ngay.split('-')[0], 10) + 1}` : '2026-2027');
        const cleanKyTen = (ky.ten_ky || '').replace(/^kỳ\s+/i, '').trim();
        const tuDMY = formatDMY(ky.tu_ngay);
        const denDMY = formatDMY(ky.den_ngay);

        const totalColCount = 2 + danhMucColumns.length + 3;
        const leftEndCol = Math.max(2, Math.floor(totalColCount / 2));
        const rightStartCol = Math.min(totalColCount, leftEndCol + 1);

        // 1. Tiêu đề đơn vị & Quốc hiệu cân đối theo số cột thực tế
        const row1Vals = new Array(totalColCount).fill('');
        row1Vals[0] = schoolInfo.so_gd;
        row1Vals[rightStartCol - 1] = 'CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM';
        ws.addRow(row1Vals);

        const row2Vals = new Array(totalColCount).fill('');
        row2Vals[0] = schoolInfo.ten_truong_upper;
        row2Vals[rightStartCol - 1] = 'Độc lập - Tự do - Hạnh phúc';
        ws.addRow(row2Vals);

        ws.addRow([]);
        ws.addRow([`BẢNG TỔNG HỢP CB-GV-NV THAM GIA CÔNG TÁC BÁN TRÚ NH ${namHoc}`]);
        ws.addRow([`${cleanKyTen ? cleanKyTen + ' ' : ''}(Từ ngày ${tuDMY} đến ngày ${denDMY})`]);
        ws.addRow([]);

        ws.mergeCells(1, 1, 1, leftEndCol);
        ws.mergeCells(1, rightStartCol, 1, totalColCount);
        ws.mergeCells(2, 1, 2, leftEndCol);
        ws.mergeCells(2, rightStartCol, 2, totalColCount);
        ws.mergeCells(4, 1, 4, totalColCount);
        ws.mergeCells(5, 1, 5, totalColCount);

        const titleRow1 = ws.getRow(1);
        titleRow1.font = { name: 'Times New Roman', size: 11, bold: true };
        titleRow1.getCell(1).alignment = { vertical: 'middle', horizontal: 'center' };
        titleRow1.getCell(rightStartCol).alignment = { vertical: 'middle', horizontal: 'center' };

        const titleRow2 = ws.getRow(2);
        titleRow2.font = { name: 'Times New Roman', size: 11, bold: true, underline: true };
        titleRow2.getCell(1).alignment = { vertical: 'middle', horizontal: 'center' };
        titleRow2.getCell(rightStartCol).alignment = { vertical: 'middle', horizontal: 'center' };

        const mainTitle = ws.getRow(4);
        mainTitle.font = { name: 'Times New Roman', size: 14, bold: true, color: { argb: 'FF1E3A8A' } };
        mainTitle.alignment = { vertical: 'middle', horizontal: 'center' };
        mainTitle.height = 24;

        const subTitle = ws.getRow(5);
        subTitle.font = { name: 'Times New Roman', size: 11, italic: true };
        subTitle.alignment = { vertical: 'middle', horizontal: 'center' };

        function getExcelColLetter(colIdx) {
            let letter = '';
            while (colIdx > 0) {
                const rem = (colIdx - 1) % 26;
                letter = String.fromCharCode(65 + rem) + letter;
                colIdx = Math.floor((colIdx - 1) / 26);
            }
            return letter;
        }

        function vnMoneyNumFmtHideZero(val = 0) {
            const n = Math.round(Number(val) || 0);
            if (n === 0) return '""';
            const abs = Math.abs(n);
            if (n < 0) {
                if (abs >= 1e9) return '0"."000"."000"."000;-0"."000"."000"."000;""';
                if (abs >= 1e6) return '0"."000"."000;-0"."000"."000;""';
                if (abs >= 1e3) return '0"."000;-0"."000;""';
                return '0;-0;""';
            }
            if (abs >= 1e9) return '0"."000"."000"."000;-0"."000"."000"."000;""';
            return '[>=1000000]0"."000"."000;[>=1000]0"."000;0';
        }

        const firstCatColLetter = getExcelColLetter(3);
        const lastCatColLetter = getExcelColLetter(2 + danhMucColumns.length);
        const totalColIdx = 2 + danhMucColumns.length + 1;
        const totalColLetter = getExcelColLetter(totalColIdx);

        // 2. Header bảng
        const headerValues = ['STT', 'HỌ VÀ TÊN'];
        danhMucColumns.forEach((c) => headerValues.push(c.ten_khoan_chi));
        headerValues.push('TỔNG CỘNG', 'TÀI KHOẢN', 'GHI CHÚ');

        const headerRow = ws.addRow(headerValues);
        const maxHeaderLen = headerValues.reduce((mx, v) => Math.max(mx, String(v || '').length), 0);
        const estLines = Math.max(2, Math.ceil(maxHeaderLen / 16));
        headerRow.height = Math.max(48, estLines * 16 + 10);
        headerRow.eachCell((cell) => {
            cell.font = { name: 'Times New Roman', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } };
            cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
            cell.border = {
                top: { style: 'thin' },
                left: { style: 'thin' },
                bottom: { style: 'thin' },
                right: { style: 'thin' },
            };
        });

        const startDataRowIndex = headerRow.number + 1;
        const endDataRowIndex = startDataRowIndex + exportRows.length - 1;
        const colSums = new Array(danhMucColumns.length).fill(0);
        let grandTotal = 0;

        // 3. Dòng dữ liệu người nhận
        exportRows.forEach((rowItem, rIdx) => {
            const rNum = startDataRowIndex + rIdx;
            const rowValues = [rowItem.stt, rowItem.ho_ten];
            danhMucColumns.forEach((col, cIdx) => {
                const val = rowItem.ctMap[col.ma_khoan_chi] || 0;
                rowValues.push(val > 0 ? val : null);
                colSums[cIdx] += val;
            });

            grandTotal += rowItem.rowTotal;
            const cleanStk = (rowItem.so_tai_khoan && rowItem.so_tai_khoan !== '-' && rowItem.so_tai_khoan !== '—') ? String(rowItem.so_tai_khoan) : '';
            const cleanGhiChu = (rowItem.ghi_chu && rowItem.ghi_chu !== '-' && rowItem.ghi_chu !== '—') ? String(rowItem.ghi_chu) : '';
            rowValues.push({
                formula: `SUM(${firstCatColLetter}${rNum}:${lastCatColLetter}${rNum})`,
                result: rowItem.rowTotal > 0 ? rowItem.rowTotal : null,
            });
            rowValues.push(cleanStk);
            rowValues.push(cleanGhiChu);

            const row = ws.addRow(rowValues);
            row.height = 24;

            row.eachCell((cell, colNum) => {
                cell.font = { name: 'Times New Roman', size: 11, bold: colNum === totalColIdx };
                cell.border = {
                    top: { style: 'thin', color: { argb: 'FFCCCCCC' } },
                    left: { style: 'thin', color: { argb: 'FFCCCCCC' } },
                    bottom: { style: 'thin', color: { argb: 'FFCCCCCC' } },
                    right: { style: 'thin', color: { argb: 'FFCCCCCC' } },
                };

                if (colNum === 1 || colNum === totalColCount - 1) {
                    cell.alignment = { vertical: 'middle', horizontal: 'center' };
                    if (colNum === totalColCount - 1) cell.numFmt = '@';
                } else if (colNum === 2 || colNum === totalColCount) {
                    cell.alignment = { vertical: 'middle', horizontal: 'left' };
                } else if ((colNum >= 3 && colNum <= 2 + danhMucColumns.length) || colNum === totalColIdx) {
                    cell.alignment = { vertical: 'middle', horizontal: 'right' };
                    const rawVal = cell.value && typeof cell.value === 'object' ? cell.value.result : cell.value;
                    cell.numFmt = vnMoneyNumFmtHideZero(rawVal);
                } else {
                    cell.alignment = { vertical: 'middle', horizontal: 'left' };
                }
            });
        });

        // 4. Dòng tổng cộng
        const totalRowValues = ['TỔNG CỘNG', ''];
        danhMucColumns.forEach((_, cIdx) => {
            const cLetter = getExcelColLetter(3 + cIdx);
            totalRowValues.push({
                formula: `SUM(${cLetter}${startDataRowIndex}:${cLetter}${endDataRowIndex})`,
                result: colSums[cIdx] > 0 ? colSums[cIdx] : null,
            });
        });
        totalRowValues.push(
            {
                formula: `SUM(${totalColLetter}${startDataRowIndex}:${totalColLetter}${endDataRowIndex})`,
                result: grandTotal > 0 ? grandTotal : null,
            },
            '',
            ''
        );

        const totalRow = ws.addRow(totalRowValues);
        totalRow.height = 28;
        totalRow.eachCell((cell, colNum) => {
            cell.font = { name: 'Times New Roman', size: 11, bold: true, color: { argb: 'FF000000' } };
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF3F4F6' } };
            cell.border = {
                top: { style: 'thin' },
                bottom: { style: 'double' },
                left: { style: 'thin', color: { argb: 'FFCCCCCC' } },
                right: { style: 'thin', color: { argb: 'FFCCCCCC' } },
            };
            if ((colNum >= 3 && colNum <= 2 + danhMucColumns.length) || colNum === totalColIdx) {
                cell.alignment = { vertical: 'middle', horizontal: 'right' };
                const rawVal = cell.value && typeof cell.value === 'object' ? cell.value.result : cell.value;
                cell.numFmt = vnMoneyNumFmtHideZero(rawVal);
            } else {
                cell.alignment = { vertical: 'middle', horizontal: 'center' };
            }
        });

        // Merge STT và Họ tên cho dòng Tổng cộng
        ws.mergeCells(`A${totalRow.number}:B${totalRow.number}`);

        // 5. Số tiền bằng chữ
        ws.addRow([]);
        const inWordsRow = ws.addRow([`Số tiền bằng chữ: ${docSoThanhChu(grandTotal)}`]);
        inWordsRow.font = { name: 'Times New Roman', size: 11, bold: true, italic: true };

        // 6. Chữ ký chuẩn theo mẫu: Người lập (trái) - GIÁM ĐỐC (phải)
        ws.addRow([]);
        const todayVN = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date());
        const isDaChot = ky.trang_thai === 'da_chot';
        const targetDateStr = isDaChot
            ? (ky.den_ngay || (ky.ngay_chot ? String(ky.ngay_chot).substring(0, 10) : todayVN))
            : todayVN;
        let dayStr = '08', monthStr = '10', yearStr = '2026';
        if (targetDateStr) {
            const parts = targetDateStr.split('-');
            if (parts.length === 3) {
                yearStr = parts[0];
                monthStr = parts[1];
                dayStr = parts[2];
            }
        }
        const dateStr = `Thành phố Hồ Chí Minh, Ngày ${dayStr} tháng ${monthStr} năm ${yearStr}`;

        const dateRowValues = new Array(totalColCount).fill('');
        const dateStartCol = Math.max(1, totalColCount - 4);
        dateRowValues[dateStartCol - 1] = dateStr;
        const dateRow = ws.addRow(dateRowValues);
        dateRow.font = { name: 'Times New Roman', size: 11, italic: true };
        ws.mergeCells(dateRow.number, dateStartCol, dateRow.number, totalColCount);
        dateRow.getCell(dateStartCol).alignment = { vertical: 'middle', horizontal: 'center' };

        const signTitleRowValues = new Array(totalColCount).fill('');
        signTitleRowValues[1] = 'Người lập';
        const gDocStartCol = Math.max(1, totalColCount - 1);
        signTitleRowValues[gDocStartCol - 1] = schoolInfo.chuc_vu_ky_upper;
        const signTitleRow = ws.addRow(signTitleRowValues);
        signTitleRow.font = { name: 'Times New Roman', size: 11, bold: true };
        signTitleRow.height = 22;
        signTitleRow.getCell(2).alignment = { vertical: 'middle', horizontal: 'center' };
        ws.mergeCells(signTitleRow.number, gDocStartCol, signTitleRow.number, totalColCount);
        signTitleRow.getCell(gDocStartCol).alignment = { vertical: 'middle', horizontal: 'center' };

        ws.addRow([]);
        ws.addRow([]);
        ws.addRow([]);

        const signNameRowValues = new Array(totalColCount).fill('');
        signNameRowValues[1] = req.user?.fullname || req.user?.username || ky.created_by_name || keToanUser?.fullname || 'Kế toán';
        signNameRowValues[gDocStartCol - 1] = schoolInfo.nguoi_ky;
        const signNameRow = ws.addRow(signNameRowValues);
        signNameRow.font = { name: 'Times New Roman', size: 11, bold: true };
        signNameRow.height = 22;
        signNameRow.getCell(2).alignment = { vertical: 'middle', horizontal: 'center' };
        ws.mergeCells(signNameRow.number, gDocStartCol, signNameRow.number, totalColCount);
        signNameRow.getCell(gDocStartCol).alignment = { vertical: 'middle', horizontal: 'center' };

        // Auto-fit độ rộng từng cột vừa khít với số tiền, nội dung và tiêu đề
        const calcFittedColWidth = (colIndex, headerText, valuesList, { minW = 10, maxW = 24, isText = false } = {}) => {
            let maxValLen = 0;
            valuesList.forEach((v) => {
                if (v === null || v === undefined || v === '') return;
                if (typeof v === 'number') {
                    const formatted = Math.round(v).toLocaleString('vi-VN');
                    if (formatted.length > maxValLen) maxValLen = formatted.length;
                } else {
                    const s = String(v).trim();
                    if (s.length > maxValLen) maxValLen = s.length;
                }
            });
            const hdr = String(headerText || '').trim();
            const longestWord = hdr
                .split(/\s+/)
                .reduce((mx, w) => Math.max(mx, w.length), 0);
            const hdrIdeal = isText
                ? Math.min(maxW, hdr.length + 3)
                : Math.min(maxW, Math.max(longestWord + 3, Math.ceil(hdr.length / 2.8) + 2));
            const valIdeal = maxValLen > 0 ? maxValLen + 3.2 : minW;
            return Math.min(maxW, Math.max(minW, valIdeal, hdrIdeal));
        };

        const colWidths = [
            { width: 5.5 },
            {
                width: calcFittedColWidth(
                    2,
                    'HỌ VÀ TÊN',
                    exportRows.map((r) => r.ho_ten),
                    { minW: 20, maxW: 30, isText: true }
                ),
            },
            ...danhMucColumns.map((c, cIdx) => ({
                width: calcFittedColWidth(
                    3 + cIdx,
                    c.ten_khoan_chi,
                    [...exportRows.map((r) => r.ctMap[c.ma_khoan_chi] || 0), colSums[cIdx]],
                    { minW: 11, maxW: 18 }
                ),
            })),
            {
                width: calcFittedColWidth(
                    totalColIdx,
                    'TỔNG CỘNG',
                    [...exportRows.map((r) => r.rowTotal), grandTotal],
                    { minW: 13, maxW: 19 }
                ),
            },
            {
                width: calcFittedColWidth(
                    totalColCount - 1,
                    'TÀI KHOẢN',
                    exportRows.map((r) => r.so_tai_khoan),
                    { minW: 14, maxW: 20, isText: true }
                ),
            },
            {
                width: calcFittedColWidth(
                    totalColCount,
                    'GHI CHÚ',
                    exportRows.map((r) => (r.ghi_chu && r.ghi_chu !== '-' && r.ghi_chu !== '—' ? r.ghi_chu : '')),
                    { minW: 12, maxW: 24, isText: true }
                ),
            },
        ];
        ws.columns = colWidths;

        // Tính lại chiều cao dòng tiêu đề vừa khít sau khi auto-fit bề rộng cột
        let maxHeaderLines = 2;
        headerValues.forEach((hdrText, idx) => {
            const w = Math.max(8, (colWidths[idx]?.width || 14) - 2);
            const lines = Math.ceil(String(hdrText || '').trim().length / (w * 0.88));
            if (lines > maxHeaderLines) maxHeaderLines = lines;
        });
        headerRow.height = Math.max(36, Math.min(72, maxHeaderLines * 15 + 10));

        const safeKyAscii = String(ky.ten_ky || `Ky_${ky.id}`)
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/đ/g, 'd')
            .replace(/Đ/g, 'D')
            .replace(/\//g, '-')
            .replace(/[^a-zA-Z0-9_-]+/g, '_')
            .replace(/_*-_*/g, '-')
            .replace(/_{2,}/g, '_')
            .replace(/^[_-]+|[_-]+$/g, '');
        const filename = `Bang_Tong_Hop_Chi_Tra_Cong_Tac_Phuc_Vu_Ban_Tru_${safeKyAscii}.xlsx`;
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        await wb.xlsx.write(res);
        res.end();
    } catch (err) {
        console.error('Lỗi xuất Excel:', err);
        return res.status(500).json({ ok: false, error: err.message });
    }
});

router._internal = {
    ensureKyDataFromDb,
    hasPriorKeToanKy,
    buildPriorKyWhere,
};

module.exports = router;
