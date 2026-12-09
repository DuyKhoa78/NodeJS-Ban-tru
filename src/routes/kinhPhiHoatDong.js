const express = require('express');
const { Op } = require('sequelize');
const ExcelJS = require('exceljs');
const {
    sequelize,
    CauHinhHeThong,
    GiaoVien,
    KeToanNguoiNhan,
    KeToanGvcnLop,
    KeToanKinhPhiKy,
    KeToanKinhPhiKhoanThu,
    KeToanKinhPhiBangChi,
    KeToanKinhPhiNguoiNhan,
    KeToanKinhPhiThietLap,
    KeToanLichSuThietLap,
} = require('../models');
const { loginRequired } = require('../middleware/auth');
const { resolveSchoolInfoForDate } = require('../utils/schoolInfo');
const { DEFAULT_GVCN_2026_2027, naturalClassSort } = require('../utils/doanhThuBanTru');
const {
    ACTIVITY_CONFIG,
    DEFAULT_BQL_MEMBERS,
    SUBJECT_LEADS,
    asMoney,
    buildSourceSignature,
    calculatePeriodSummary,
    calculatePayoutRows,
    numberToVietnameseWords,
} = require('../utils/kinhPhiHoatDong');

const router = express.Router();

// Express 4 không tự chuyển Promise rejection sang middleware lỗi.
// Chỉ bọc các handler async của router này để mọi lỗi DB đều trả JSON thay vì làm treo request.
['get', 'post', 'put', 'patch', 'delete'].forEach((method) => {
    const register = router[method].bind(router);
    router[method] = (path, ...handlers) => register(
        path,
        ...handlers.map((handler) => {
            if (Array.isArray(handler)) {
                return handler.map((item) => item?.constructor?.name === 'AsyncFunction'
                    ? (req, res, next) => Promise.resolve(item(req, res, next)).catch(next)
                    : item);
            }
            return handler?.constructor?.name === 'AsyncFunction'
                ? (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next)
                : handler;
        })
    );
});

function requireFinanceAccess(req, res, next) {
    const user = req.user || req.session?.user;
    if (!user) return res.status(401).json({ ok: false, error: 'Chưa đăng nhập' });
    if (
        user.is_superuser === true ||
        user.role === 'super_admin' ||
        user.is_ke_toan === true ||
        user.role === 'ke_toan'
    ) {
        return next();
    }
    return res.status(403).json({
        ok: false,
        error: 'Chỉ Super Admin và Kế toán được truy cập dữ liệu kinh phí hoạt động',
    });
}

const financeOnly = [loginRequired, requireFinanceAccess];

function currentUser(req) {
    const user = req.user || req.session?.user || {};
    return {
        id: user.id || null,
        name: user.fullname || user.username || 'Kế toán',
        role: user.is_superuser === true || user.role === 'super_admin' ? 'Super Admin' : 'Kế toán',
    };
}

async function audit(req, action, content) {
    const user = currentUser(req);
    await KeToanLichSuThietLap.create({
        hanh_dong: action,
        noi_dung: content,
        nguoi_thao_tac_id: user.id,
        nguoi_thao_tac_ten: user.name,
        chuc_vu: user.role,
        created_at: new Date(),
    }).catch((err) => console.warn('Audit KinhPhiHoatDong:', err.message));
}

function normalizeDate(value) {
    if (!value) return '';
    if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
    const text = String(value).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
        const parsed = new Date(`${text}T00:00:00Z`);
        return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === text ? text : '';
    }
    const dmy = text.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/);
    if (!dmy) return '';
    const [, d, m, y] = dmy;
    const result = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const parsed = new Date(`${result}T00:00:00Z`);
    return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== result ? '' : result;
}

function parseNullableNumber(value) {
    if (value === '' || value === null || value === undefined) return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
}

function validatePeriodPayload(body, partial = false) {
    const errors = [];
    if (!partial || body.nam_hoc !== undefined) {
        if (!/^\d{4}-\d{4}$/.test(String(body.nam_hoc || ''))) errors.push('Năm học phải có dạng 2025-2026');
    }
    if (!partial || body.loai_hoat_dong !== undefined) {
        if (!ACTIVITY_CONFIG[body.loai_hoat_dong]) errors.push('Loại hoạt động không hợp lệ');
    }
    if (!partial || body.ten_dot !== undefined) {
        if (!String(body.ten_dot || '').trim()) errors.push('Tên đợt thu không được để trống');
    }
    const retained = Number(body.ty_le_trich);
    const invoice = Number(body.ty_le_hoa_don);
    if (Number.isFinite(retained) && Number.isFinite(invoice) && Math.abs(retained + invoice - 100) > 0.001) {
        errors.push('Tỷ lệ trích và tỷ lệ hóa đơn phải bằng 100%');
    }
    ['don_gia', 'ty_le_trich', 'ty_le_hoa_don', 'ty_le_thue_tndn', 'ty_le_csvc', 'tien_to_truong', 'tien_gvcn'].forEach((key) => {
        if (body[key] !== undefined && (!Number.isFinite(Number(body[key])) || Number(body[key]) < 0)) {
            errors.push(`${key} phải là số không âm`);
        }
    });
    if (!partial || body.so_hs_thu_cong !== undefined) {
        const hs = Math.round(Number(body.so_hs_thu_cong) || 0);
        if (hs <= 0) errors.push('Số lượng học sinh phải lớn hơn 0');
    }
    if (
        body.thang !== undefined &&
        body.thang !== null &&
        body.thang !== '' &&
        ![1, 2, 3, 4, 5, 9, 10, 11, 12].includes(Number(body.thang))
    ) {
        errors.push('Tháng trong năm học chỉ từ Tháng 9 đến Tháng 5 (không bao gồm tháng 6, 7, 8)');
    }
    return errors;
}

const SCHOOL_MONTH_ORDER = [9, 10, 11, 12, 1, 2, 3, 4, 5];

function sortPeriodsBySchoolMonth(rows = []) {
    return [...rows].sort((a, b) => {
        const idxA = SCHOOL_MONTH_ORDER.indexOf(Number(a.thang));
        const idxB = SCHOOL_MONTH_ORDER.indexOf(Number(b.thang));
        const rankA = idxA >= 0 ? idxA : 99;
        const rankB = idxB >= 0 ? idxB : 99;
        if (rankA !== rankB) return rankA - rankB;
        const dotA = Number(a.dot_thu) || 1;
        const dotB = Number(b.dot_thu) || 1;
        if (dotA !== dotB) return dotA - dotB;
        return (Number(a.id) || 0) - (Number(b.id) || 0);
    });
}

function formatBatchCode(thang, dotThu) {
    const m = Number(thang);
    const d = Math.max(1, Number(dotThu) || 1);
    const mStr = m < 9 ? String(m).padStart(2, '0') : String(m);
    return `${mStr} (D${d})`;
}

function periodPayload(body, user, defaults = {}) {
    const activityDefaults = ACTIVITY_CONFIG[body.loai_hoat_dong] || {};
    const value = (key) => body[key] !== undefined ? body[key] : (defaults[key] !== undefined ? defaults[key] : activityDefaults[key]);
    const thangNum = value('thang') === '' || value('thang') === null ? null : Number(value('thang'));
    const kyQuyetToan =
        value('ky_quyet_toan') === '' || value('ky_quyet_toan') === null || value('ky_quyet_toan') === undefined
            ? thangNum
            : Number(value('ky_quyet_toan'));
    const dotThu = Math.max(1, Math.round(Number(value('dot_thu')) || 1));
    return {
        nam_hoc: String(value('nam_hoc') || '').trim(),
        loai_hoat_dong: value('loai_hoat_dong'),
        ten_dot: String(value('ten_dot') || '').trim(),
        thang: thangNum,
        ky_quyet_toan: kyQuyetToan,
        dot_thu: dotThu,
        nam: value('nam') === '' || value('nam') === null ? null : Number(value('nam')),
        tu_ngay: normalizeDate(value('tu_ngay')) || null,
        den_ngay: normalizeDate(value('den_ngay')) || null,
        so_hs_thu_cong: Math.max(0, Math.round(Number(value('so_hs_thu_cong')) || 0)),
        doanh_thu_thu_cong: Math.max(0, asMoney(value('doanh_thu_thu_cong'))),
        ngay_hoa_don: normalizeDate(value('ngay_hoa_don')) || null,
        don_gia: Number(value('don_gia')) || 0,
        ty_le_trich: Number(value('ty_le_trich')) || 0,
        ty_le_hoa_don: Number(value('ty_le_hoa_don')) || 0,
        ty_le_thue_tndn: Number(value('ty_le_thue_tndn')) || 0,
        ty_le_csvc: Number(value('ty_le_csvc')) || 0,
        tien_to_truong: Number(value('tien_to_truong')) || 0,
        tien_gvcn: Number(value('tien_gvcn')) || 0,
        ghi_chu: String(value('ghi_chu') || '').trim(),
        updated_by_id: user.id,
        updated_by_name: user.name,
    };
}

function validateTransactionRow(row) {
    const cleaned = {
        ma_hoc_sinh: String(row.ma_hoc_sinh || '').trim(),
        ho_ten: String(row.ho_ten || '').trim(),
        lop: String(row.lop || '').trim(),
        ngay_thu: normalizeDate(row.ngay_thu),
        so_chung_tu: String(row.so_chung_tu || '').trim(),
        so_tien: asMoney(row.so_tien),
        hinh_thuc_thu: String(row.hinh_thuc_thu || '').trim(),
        nguon_file: String(row.nguon_file || '').trim(),
        nguon_sheet: String(row.nguon_sheet || '').trim(),
        dong_nguon: Number(row.dong_nguon) || null,
        ghi_chu: String(row.ghi_chu || '').trim(),
    };
    const errors = [];
    if (!cleaned.ma_hoc_sinh) errors.push('Thiếu mã học sinh');
    if (!cleaned.ho_ten) errors.push('Thiếu họ tên');
    if (!cleaned.ngay_thu) errors.push('Ngày thu không hợp lệ');
    if (cleaned.so_tien <= 0) errors.push('Số tiền phải lớn hơn 0');
    cleaned.chu_ky_nguon = buildSourceSignature(cleaned);
    return { cleaned, errors };
}

async function loadPeriodWithData(id) {
    return KeToanKinhPhiKy.findByPk(id, {
        include: [
            { model: KeToanKinhPhiKhoanThu, as: 'khoan_thu', required: false },
            {
                model: KeToanKinhPhiBangChi,
                as: 'bang_chi',
                required: false,
                include: [{ model: KeToanKinhPhiNguoiNhan, as: 'nguoi_nhan', required: false }],
            },
        ],
        order: [[{ model: KeToanKinhPhiKhoanThu, as: 'khoan_thu' }, 'ngay_thu', 'ASC']],
    });
}

function sumSheetBqlOnly(sheet) {
    const rows = sheet?.nguoi_nhan;
    if (Array.isArray(rows) && rows.length > 0) {
        const bqlRows = rows.filter((r) => (Number(r.he_so) || 0) > 0);
        if (bqlRows.length > 0) {
            return bqlRows.reduce((sum, r) => sum + asMoney(r.so_tien), 0);
        }
    }
    return asMoney(sheet?.tong_tien);
}

function serializePeriod(periodModel) {
    const period = periodModel.toJSON ? periodModel.toJSON() : periodModel;
    const payouts = period.bang_chi || [];
    const actualPayout = payouts.reduce((sum, sheet) => sum + sumSheetBqlOnly(sheet), 0);
    return {
        ...period,
        tong_hop: calculatePeriodSummary(period, period.khoan_thu || [], actualPayout),
    };
}

function normalizePersonKey(name) {
    return String(name || '')
        .normalize('NFC')
        .trim()
        .replace(/\s+/g, ' ')
        .toLowerCase();
}

async function buildPersonBankLookup() {
    const [gvs, recentNns] = await Promise.all([
        GiaoVien
            ? GiaoVien.findAll({ attributes: ['id', 'ho_ten', 'so_tai_khoan'], raw: true }).catch(() => [])
            : [],
        KeToanNguoiNhan
            ? KeToanNguoiNhan.findAll({
                attributes: ['ho_ten', 'so_tai_khoan'],
                order: [['id', 'DESC']],
                raw: true,
            }).catch(() => [])
            : [],
    ]);
    const byName = {};
    DEFAULT_GVCN_2026_2027.forEach((d) => {
        const key = normalizePersonKey(d.ho_ten);
        if (key && d.so_tai_khoan) {
            byName[key] = String(d.so_tai_khoan).trim();
        }
    });
    gvs.forEach((g) => {
        const key = normalizePersonKey(g.ho_ten);
        const stk = g.so_tai_khoan ? String(g.so_tai_khoan).trim() : '';
        if (key && stk) byName[key] = stk;
    });
    recentNns.forEach((nn) => {
        const key = normalizePersonKey(nn.ho_ten);
        const stk = nn.so_tai_khoan ? String(nn.so_tai_khoan).trim() : '';
        if (key && stk && !byName[key]) byName[key] = stk;
    });
    return byName;
}

async function getLiveGvcnList(namHoc, thang = null) {
    const bankByName = await buildPersonBankLookup();
    const defaultByClass = {};
    DEFAULT_GVCN_2026_2027.forEach((d) => {
        defaultByClass[String(d.lop || '').trim().toUpperCase()] = d;
    });

    let rawRows = [];
    if (KeToanGvcnLop && namHoc) {
        if (thang) {
            rawRows = await KeToanGvcnLop.findAll({
                where: {
                    nam_hoc: String(namHoc),
                    thang: Number(thang),
                    kich_hoat: { [Op.ne]: false },
                },
                order: [['stt', 'ASC'], ['id', 'ASC']],
                raw: true,
            }).catch(() => []);
        }
        if (!rawRows.length) {
            const allInYear = await KeToanGvcnLop.findAll({
                where: {
                    nam_hoc: String(namHoc),
                    kich_hoat: { [Op.ne]: false },
                },
                order: [['nam', 'DESC'], ['thang', 'DESC'], ['stt', 'ASC'], ['id', 'ASC']],
                raw: true,
            }).catch(() => []);
            const seenClass = new Set();
            allInYear.forEach((r) => {
                const cls = String(r.lop || '').trim().toUpperCase();
                if (cls && !seenClass.has(cls)) {
                    seenClass.add(cls);
                    rawRows.push(r);
                }
            });
        }
    }

    const sourceList = rawRows.length ? rawRows : DEFAULT_GVCN_2026_2027;
    const seenFinalClass = new Set();
    return sourceList
        .map((item) => {
            const lop = String(item.lop || '').trim();
            const def = defaultByClass[lop.toUpperCase()];
            const hoTen = String(item.ho_ten || def?.ho_ten || '').trim();
            const stk =
                String(item.so_tai_khoan || '').trim() ||
                bankByName[normalizePersonKey(hoTen)] ||
                String(def?.so_tai_khoan || '').trim();
            return {
                lop,
                ho_ten: hoTen,
                so_tai_khoan: stk,
            };
        })
        .filter((item) => {
            const clsKey = item.lop.toUpperCase();
            if (!clsKey || !item.ho_ten || seenFinalClass.has(clsKey)) return false;
            seenFinalClass.add(clsKey);
            return true;
        })
        .sort((a, b) => naturalClassSort(a.lop, b.lop));
}

let thietLapTableEnsured = false;
async function ensureThietLapTable() {
    if (thietLapTableEnsured) return;
    await sequelize
        .query(`
      CREATE TABLE IF NOT EXISTS "core_ke_toan_kinh_phi_thiet_lap" (
        "id" SERIAL PRIMARY KEY,
        "nam_hoc" VARCHAR(20) NOT NULL,
        "loai_hoat_dong" VARCHAR(30) NOT NULL,
        "don_gia" NUMERIC(15,2) NOT NULL DEFAULT 90000,
        "ty_le_trich" NUMERIC(7,4) NOT NULL DEFAULT 17,
        "ty_le_hoa_don" NUMERIC(7,4) NOT NULL DEFAULT 83,
        "ty_le_thue_tndn" NUMERIC(7,4) NOT NULL DEFAULT 2,
        "ty_le_csvc" NUMERIC(7,4) NOT NULL DEFAULT 5,
        "tien_to_truong" NUMERIC(15,2) NOT NULL DEFAULT 500000,
        "tien_gvcn" NUMERIC(15,2) NOT NULL DEFAULT 4350000,
        "updated_by_id" INTEGER,
        "updated_by_name" VARCHAR(255),
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE ("nam_hoc", "loai_hoat_dong")
      );
      ALTER TABLE "core_ke_toan_kinh_phi_ky"
        ADD COLUMN IF NOT EXISTS "so_hs_thu_cong" INTEGER NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS "doanh_thu_thu_cong" NUMERIC(15,2) NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS "ngay_hoa_don" DATE,
        ADD COLUMN IF NOT EXISTS "ky_quyet_toan" INTEGER,
        ADD COLUMN IF NOT EXISTS "dot_thu" INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE "core_ke_toan_kinh_phi_thiet_lap"
        ADD COLUMN IF NOT EXISTS "so_lop_gvcn" INTEGER NOT NULL DEFAULT 29,
        ADD COLUMN IF NOT EXISTS "muc_gvcn_lop" NUMERIC(15,2) NOT NULL DEFAULT 150000;
      ALTER TABLE "core_ke_toan_kinh_phi_bang_chi"
        ADD COLUMN IF NOT EXISTS "danh_sach_ky_id" JSONB;
      CREATE TABLE IF NOT EXISTS "core_ke_toan_kinh_phi_cau_hinh_bql" (
        "id" SERIAL PRIMARY KEY,
        "nam_hoc" VARCHAR(20) NOT NULL UNIQUE,
        "danh_sach_bql" JSONB NOT NULL DEFAULT '[]'::jsonb,
        "to_truong_bm" JSONB NOT NULL DEFAULT '{}'::jsonb,
        "updated_by_id" INTEGER,
        "updated_by_name" VARCHAR(255),
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      UPDATE "core_ke_toan_kinh_phi_ky" k
        SET "tien_gvcn" = 4350000
        WHERE k."nam_hoc" = '2026-2027'
          AND k."trang_thai" = 'nhap'
          AND COALESCE(k."dot_thu", 1) = 1
          AND k."tien_gvcn" = 4200000
          AND NOT EXISTS (
            SELECT 1 FROM "core_ke_toan_kinh_phi_thiet_lap" t
            WHERE t."nam_hoc" = k."nam_hoc" AND t."loai_hoat_dong" = k."loai_hoat_dong"
          );
    `)
        .catch(() => { });
    thietLapTableEnsured = true;
}

async function getSystemNamHoc() {
    const cauHinh = CauHinhHeThong
        ? await CauHinhHeThong.findOne({ raw: true }).catch(() => null)
        : null;
    return cauHinh?.nam_hoc && cauHinh.nam_hoc !== '2025-2026' ? cauHinh.nam_hoc : '2026-2027';
}

async function getActivitySettingsMap(namHoc) {
    await ensureThietLapTable();
    const gvcnList = namHoc ? await getLiveGvcnList(namHoc, null) : [];
    const defaultLopCount = gvcnList.length || 29;
    const base = {
        bong_ban: {
            ...ACTIVITY_CONFIG.bong_ban,
            so_lop_gvcn: defaultLopCount,
            tien_gvcn: Math.round(defaultLopCount * ACTIVITY_CONFIG.bong_ban.muc_gvcn_lop),
        },
        tieng_anh: {
            ...ACTIVITY_CONFIG.tieng_anh,
            so_lop_gvcn: defaultLopCount,
            tien_gvcn: Math.round(defaultLopCount * ACTIVITY_CONFIG.tieng_anh.muc_gvcn_lop),
        },
        ai: {
            ...ACTIVITY_CONFIG.ai,
            so_lop_gvcn: defaultLopCount,
            tien_gvcn: Math.round(defaultLopCount * ACTIVITY_CONFIG.ai.muc_gvcn_lop),
        },
    };
    if (!KeToanKinhPhiThietLap || !namHoc) return base;
    const savedRows = await KeToanKinhPhiThietLap.findAll({
        where: { nam_hoc: String(namHoc) },
        raw: true,
    }).catch(() => []);

    savedRows.forEach((row) => {
        if (base[row.loai_hoat_dong]) {
            const trich = Number(row.ty_le_trich) || 0;
            const soLop =
                row.so_lop_gvcn !== undefined && row.so_lop_gvcn !== null
                    ? Number(row.so_lop_gvcn)
                    : defaultLopCount;
            const mucLop = row.muc_gvcn_lop !== undefined && row.muc_gvcn_lop !== null ? Number(row.muc_gvcn_lop) : 150000;
            base[row.loai_hoat_dong] = {
                ...base[row.loai_hoat_dong],
                don_gia: Number(row.don_gia) || 0,
                ty_le_trich: trich,
                ty_le_hoa_don: Math.round((100 - trich) * 100) / 100,
                ty_le_thue_tndn: Number(row.ty_le_thue_tndn) || 0,
                ty_le_csvc: Number(row.ty_le_csvc) || 0,
                tien_to_truong: Number(row.tien_to_truong) || 0,
                so_lop_gvcn: soLop,
                muc_gvcn_lop: mucLop,
                tien_gvcn: Math.round(soLop * mucLop),
            };
        }
    });
    return base;
}

async function getBqlConfigForYear(namHoc) {
    await ensureThietLapTable();
    const bankByName = await buildPersonBankLookup();
    const defaultMembers = DEFAULT_BQL_MEMBERS.map((m, idx) => ({
        stt: idx + 1,
        ma_nhan_su: String(m.ma_nhan_su || ''),
        ho_ten: String(m.ho_ten || '').trim(),
        nhiem_vu: String(m.nhiem_vu || '').trim(),
        he_so: Number(m.he_so) || 0,
        so_tai_khoan:
            String(m.so_tai_khoan || '').trim() || bankByName[normalizePersonKey(m.ho_ten)] || '',
    }));
    const defaultLeads = {
        bong_ban: {
            ho_ten: SUBJECT_LEADS.bong_ban.ho_ten,
            nhiem_vu: SUBJECT_LEADS.bong_ban.nhiem_vu,
            so_tai_khoan:
                bankByName[normalizePersonKey(SUBJECT_LEADS.bong_ban.ho_ten)] ||
                SUBJECT_LEADS.bong_ban.so_tai_khoan ||
                '',
        },
        tieng_anh: {
            ho_ten: SUBJECT_LEADS.tieng_anh.ho_ten,
            nhiem_vu: SUBJECT_LEADS.tieng_anh.nhiem_vu,
            so_tai_khoan:
                bankByName[normalizePersonKey(SUBJECT_LEADS.tieng_anh.ho_ten)] ||
                SUBJECT_LEADS.tieng_anh.so_tai_khoan ||
                '',
        },
        ai: {
            ho_ten: SUBJECT_LEADS.ai.ho_ten,
            nhiem_vu: SUBJECT_LEADS.ai.nhiem_vu,
            so_tai_khoan:
                bankByName[normalizePersonKey(SUBJECT_LEADS.ai.ho_ten)] ||
                SUBJECT_LEADS.ai.so_tai_khoan ||
                '',
        },
    };

    if (!namHoc) {
        return {
            danh_sach_bql: defaultMembers,
            to_truong_bm: defaultLeads,
            default_danh_sach_bql: defaultMembers,
            default_to_truong_bm: defaultLeads,
        };
    }

    const [rows] = await sequelize
        .query(
            `SELECT "nam_hoc", "danh_sach_bql", "to_truong_bm"
       FROM "core_ke_toan_kinh_phi_cau_hinh_bql"
       WHERE "nam_hoc" = :namHoc
       LIMIT 1`,
            { replacements: { namHoc: String(namHoc) } }
        )
        .catch(() => [[]]);

    let row = rows?.[0];
    if (!row) {
        const [priorRows] = await sequelize
            .query(
                `SELECT "nam_hoc", "danh_sach_bql", "to_truong_bm"
         FROM "core_ke_toan_kinh_phi_cau_hinh_bql"
         ORDER BY "nam_hoc" DESC
         LIMIT 1`
            )
            .catch(() => [[]]);
        row = priorRows?.[0] || null;
    }

    const savedMembers =
        Array.isArray(row?.danh_sach_bql) && row.danh_sach_bql.length
            ? row.danh_sach_bql
                .filter((m) => String(m?.ho_ten || '').trim())
                .map((m, idx) => ({
                    stt: idx + 1,
                    ma_nhan_su: String(m.ma_nhan_su || '').trim(),
                    ho_ten: String(m.ho_ten || '').trim(),
                    nhiem_vu: String(m.nhiem_vu || '').trim(),
                    he_so: Math.max(0, Number(m.he_so) || 0),
                    so_tai_khoan:
                        String(m.so_tai_khoan || '').trim() ||
                        bankByName[normalizePersonKey(m.ho_ten)] ||
                        '',
                }))
            : defaultMembers;

    const savedLeadsRaw = row?.to_truong_bm && typeof row.to_truong_bm === 'object' ? row.to_truong_bm : {};
    const savedLeads = {
        bong_ban: {
            ho_ten: String(savedLeadsRaw.bong_ban?.ho_ten || defaultLeads.bong_ban.ho_ten).trim(),
            nhiem_vu: String(savedLeadsRaw.bong_ban?.nhiem_vu || defaultLeads.bong_ban.nhiem_vu).trim(),
            so_tai_khoan: String(
                savedLeadsRaw.bong_ban?.so_tai_khoan ?? defaultLeads.bong_ban.so_tai_khoan
            ).trim(),
        },
        tieng_anh: {
            ho_ten: String(savedLeadsRaw.tieng_anh?.ho_ten || defaultLeads.tieng_anh.ho_ten).trim(),
            nhiem_vu: String(savedLeadsRaw.tieng_anh?.nhiem_vu || defaultLeads.tieng_anh.nhiem_vu).trim(),
            so_tai_khoan: String(
                savedLeadsRaw.tieng_anh?.so_tai_khoan ?? defaultLeads.tieng_anh.so_tai_khoan
            ).trim(),
        },
        ai: {
            ho_ten: String(savedLeadsRaw.ai?.ho_ten || defaultLeads.ai.ho_ten).trim(),
            nhiem_vu: String(savedLeadsRaw.ai?.nhiem_vu || defaultLeads.ai.nhiem_vu).trim(),
            so_tai_khoan: String(
                savedLeadsRaw.ai?.so_tai_khoan ?? defaultLeads.ai.so_tai_khoan
            ).trim(),
        },
    };

    return {
        danh_sach_bql: savedMembers,
        to_truong_bm: savedLeads,
        default_danh_sach_bql: defaultMembers,
        default_to_truong_bm: defaultLeads,
    };
}

router.get('/meta', financeOnly, async (req, res) => {
    const [years, defaultNamHoc, schoolInfo] = await Promise.all([
        KeToanKinhPhiKy.findAll({
            attributes: [[sequelize.fn('DISTINCT', sequelize.col('nam_hoc')), 'nam_hoc']],
            raw: true,
        }).catch(() => []),
        getSystemNamHoc(),
        getSchoolInfoForRef(),
    ]);
    const [activities, bqlConfig, gvcnList, teachersRaw] = await Promise.all([
        getActivitySettingsMap(defaultNamHoc),
        getBqlConfigForYear(defaultNamHoc),
        getLiveGvcnList(defaultNamHoc),
        GiaoVien.findAll({
            attributes: ['id', 'ho_ten', 'so_tai_khoan'],
            order: [['ho_ten', 'ASC']],
            raw: true,
        }).catch(() => []),
    ]);
    const schoolYears = Array.from(
        new Set([defaultNamHoc, ...years.map((r) => r.nam_hoc).filter(Boolean)])
    ).sort().reverse();

    return res.json({
        ok: true,
        default_nam_hoc: defaultNamHoc,
        school_info: schoolInfo,
        activities,
        default_activities: ACTIVITY_CONFIG,
        bql_config: bqlConfig,
        gvcn_list: gvcnList,
        teachers: teachersRaw,
        school_years: schoolYears,
        payout_types: [
            { value: 'bql', label: 'Ban quản lý' },
            { value: 'to_truong', label: 'Tổ trưởng bộ môn' },
            { value: 'khac', label: 'Hỗ trợ khác' },
        ],
        unresolved_rules: [
            'Một số sheet cũ ghi CSVC 1% hoặc 2%, trong khi bảng tổng hợp chính tính 5% trên phần trích sau thuế. Mỗi đợt cho phép lưu tỷ lệ snapshot để đối chiếu.',
            'Tháng 05 có khoản thu nửa tháng. Hệ thống lấy đúng số tiền từng giao dịch/đơn giá của đợt, không tự động chia đôi.',
            'Trường hợp nghỉ phép của thành viên BQL được nhập số ngày hưởng/số ngày chuẩn và phải có ghi chú; hệ thống không tự suy đoán ngày công.',
        ],
    });
});

router.get('/cau-hinh-bql', financeOnly, async (req, res) => {
    const namHoc = req.query.nam_hoc ? String(req.query.nam_hoc).trim() : await getSystemNamHoc();
    const [data, gvcnList, teachersRaw] = await Promise.all([
        getBqlConfigForYear(namHoc),
        getLiveGvcnList(namHoc),
        GiaoVien.findAll({
            attributes: ['id', 'ho_ten', 'so_tai_khoan'],
            order: [['ho_ten', 'ASC']],
            raw: true,
        }).catch(() => []),
    ]);
    return res.json({
        ok: true,
        nam_hoc: namHoc,
        ...data,
        gvcn_list: gvcnList,
        teachers: teachersRaw,
    });
});

router.put('/cau-hinh-bql', financeOnly, async (req, res) => {
    await ensureThietLapTable();
    const namHoc = req.body.nam_hoc ? String(req.body.nam_hoc).trim() : await getSystemNamHoc();
    if (!/^\d{4}-\d{4}$/.test(namHoc)) {
        return res.status(400).json({ ok: false, error: 'Năm học không hợp lệ' });
    }

    const rawMembers = Array.isArray(req.body.danh_sach_bql) ? req.body.danh_sach_bql : [];
    const cleanedMembers = rawMembers
        .map((m) => ({
            ma_nhan_su: String(m?.ma_nhan_su || '').trim(),
            ho_ten: String(m?.ho_ten || '').trim(),
            nhiem_vu: String(m?.nhiem_vu || '').trim(),
            he_so: Math.max(0, Number(m?.he_so) || 0),
            so_tai_khoan: String(m?.so_tai_khoan || '').trim(),
        }))
        .filter((m) => m.ho_ten);

    if (!cleanedMembers.length) {
        return res.status(400).json({ ok: false, error: 'Danh sách Ban quản lý phải có ít nhất 1 thành viên' });
    }
    const totalHs = cleanedMembers.reduce((s, m) => s + m.he_so, 0);
    if (totalHs <= 0) {
        return res.status(400).json({ ok: false, error: 'Tổng hệ số Ban quản lý phải lớn hơn 0' });
    }

    const rawLeads = req.body.to_truong_bm && typeof req.body.to_truong_bm === 'object'
        ? req.body.to_truong_bm
        : {};
    const cleanedLeads = {
        bong_ban: {
            ho_ten: String(rawLeads.bong_ban?.ho_ten || SUBJECT_LEADS.bong_ban.ho_ten).trim(),
            nhiem_vu: String(rawLeads.bong_ban?.nhiem_vu || SUBJECT_LEADS.bong_ban.nhiem_vu).trim(),
            so_tai_khoan: String(rawLeads.bong_ban?.so_tai_khoan ?? SUBJECT_LEADS.bong_ban.so_tai_khoan).trim(),
        },
        tieng_anh: {
            ho_ten: String(rawLeads.tieng_anh?.ho_ten || SUBJECT_LEADS.tieng_anh.ho_ten).trim(),
            nhiem_vu: String(rawLeads.tieng_anh?.nhiem_vu || SUBJECT_LEADS.tieng_anh.nhiem_vu).trim(),
            so_tai_khoan: String(rawLeads.tieng_anh?.so_tai_khoan ?? SUBJECT_LEADS.tieng_anh.so_tai_khoan).trim(),
        },
        ai: {
            ho_ten: String(rawLeads.ai?.ho_ten ?? SUBJECT_LEADS.ai.ho_ten).trim(),
            nhiem_vu: String(rawLeads.ai?.nhiem_vu || SUBJECT_LEADS.ai.nhiem_vu).trim(),
            so_tai_khoan: String(rawLeads.ai?.so_tai_khoan ?? SUBJECT_LEADS.ai.so_tai_khoan).trim(),
        },
    };

    const user = currentUser(req);
    await sequelize.query(
        `INSERT INTO "core_ke_toan_kinh_phi_cau_hinh_bql"
       ("nam_hoc", "danh_sach_bql", "to_truong_bm", "updated_by_id", "updated_by_name", "created_at", "updated_at")
     VALUES (:namHoc, :bqlJson::jsonb, :leadsJson::jsonb, :userId, :userName, NOW(), NOW())
     ON CONFLICT ("nam_hoc") DO UPDATE SET
       "danh_sach_bql" = EXCLUDED."danh_sach_bql",
       "to_truong_bm" = EXCLUDED."to_truong_bm",
       "updated_by_id" = EXCLUDED."updated_by_id",
       "updated_by_name" = EXCLUDED."updated_by_name",
       "updated_at" = NOW()`,
        {
            replacements: {
                namHoc,
                bqlJson: JSON.stringify(cleanedMembers),
                leadsJson: JSON.stringify(cleanedLeads),
                userId: user.id,
                userName: user.name,
            },
        }
    );

    let syncedSheets = 0;
    if (req.body.cap_nhat_bang_chi_nhap !== false) {
        const openSheets = await KeToanKinhPhiBangChi.findAll({
            where: { trang_thai: 'nhap', loai_bang: 'bql' },
            include: [
                { model: KeToanKinhPhiKy, as: 'ky', where: { nam_hoc: namHoc }, required: true },
                { model: KeToanKinhPhiNguoiNhan, as: 'nguoi_nhan', required: false },
            ],
        });
        for (const sModel of openSheets) {
            const sj = sModel.toJSON();
            const { periods } = await computeSheetBqlPool(sj);
            if (!periods.length) continue;
            // Lọc bỏ các dòng BQL và Tổ trưởng cũ để nạp từ cấu hình mới, giữ các dòng GVCN/khác
            const nonBqlNonTt = (sj.nguoi_nhan || []).filter((r) => {
                const hs = Number(r.he_so) || 0;
                if (hs > 0) return false;
                const isGvcn =
                    String(r.nhiem_vu || '').toUpperCase().includes('GVCN') ||
                    /^\d{1,2}[A-Za-z]+\d*$/.test(String(r.ma_nhan_su || '').trim());
                if (isGvcn) return false; // buildUnifiedPayoutRows sẽ nạp lại danh sách GVCN mới nhất
                const isTt =
                    String(r.ma_nhan_su || '').trim().toUpperCase() === 'TT' ||
                    String(r.nhiem_vu || '').toLowerCase().includes('tổ trưởng');
                return !isTt;
            });
            const unified = await buildUnifiedPayoutRows(periods, nonBqlNonTt);
            const calculated = unified.rows;
            await sequelize.transaction(async (transaction) => {
                await KeToanKinhPhiNguoiNhan.destroy({ where: { bang_chi_id: sModel.id }, transaction });
                if (calculated.length) {
                    await KeToanKinhPhiNguoiNhan.bulkCreate(
                        calculated.map((row, index) => ({
                            bang_chi_id: sModel.id,
                            stt: index + 1,
                            ma_nhan_su: String(row.ma_nhan_su || '').trim(),
                            ho_ten: String(row.ho_ten || '').trim(),
                            nhiem_vu: String(row.nhiem_vu || '').trim(),
                            so_tai_khoan: String(row.so_tai_khoan || '').trim(),
                            he_so: Math.max(0, Number(row.he_so) || 0),
                            ngay_cong_chuan: parseNullableNumber(row.ngay_cong_chuan),
                            ngay_huong: parseNullableNumber(row.ngay_huong),
                            tien_dieu_chinh: asMoney(row.tien_dieu_chinh),
                            so_tien: asMoney(row.so_tien),
                            ghi_chu: String(row.ghi_chu || '').trim(),
                        })),
                        { transaction }
                    );
                }
                await sModel.update(
                    {
                        tong_tien: calculated.reduce((sum, row) => sum + asMoney(row.so_tien), 0),
                        updated_by_id: user.id,
                        updated_by_name: user.name,
                    },
                    { transaction }
                );
            });
            syncedSheets += 1;
        }
    }

    await audit(
        req,
        'CAP_NHAT_CAU_HINH_BQL_KINH_PHI',
        `Cập nhật cấu hình Ban quản lý năm học ${namHoc} (${cleanedMembers.length} thành viên, tổng hệ số ${totalHs})`
    );

    const updatedConfig = await getBqlConfigForYear(namHoc);
    return res.json({
        ok: true,
        nam_hoc: namHoc,
        synced_sheets: syncedSheets,
        bql_config: updatedConfig,
    });
});

router.get('/thiet-lap', financeOnly, async (req, res) => {
    const namHoc = req.query.nam_hoc ? String(req.query.nam_hoc) : await getSystemNamHoc();
    const activities = await getActivitySettingsMap(namHoc);
    return res.json({ ok: true, nam_hoc: namHoc, activities, default_activities: ACTIVITY_CONFIG });
});

router.put('/thiet-lap/:loai_hoat_dong', financeOnly, async (req, res) => {
    await ensureThietLapTable();
    const activity = req.params.loai_hoat_dong;
    if (!ACTIVITY_CONFIG[activity]) {
        return res.status(400).json({ ok: false, error: 'Loại hoạt động không hợp lệ' });
    }
    const namHoc = req.body.nam_hoc ? String(req.body.nam_hoc).trim() : await getSystemNamHoc();
    const inputKeys = [
        'don_gia',
        'ty_le_trich',
        'ty_le_thue_tndn',
        'ty_le_csvc',
        'tien_to_truong',
        'so_lop_gvcn',
        'muc_gvcn_lop',
    ];
    const values = {};
    for (const key of inputKeys) {
        const fallback = ACTIVITY_CONFIG[activity][key] ?? 0;
        const raw = req.body[key] !== undefined ? req.body[key] : fallback;
        const num = Number(raw);
        if (!Number.isFinite(num) || num < 0) {
            return res.status(400).json({ ok: false, error: `${key} phải là số không âm` });
        }
        values[key] = num;
    }
    if (values.ty_le_trich > 100) {
        return res.status(400).json({ ok: false, error: 'Tỷ lệ trích giữ lại không được vượt quá 100%' });
    }
    // Công thức cố định giống Excel: Xuất HĐ = 100% - Tỷ lệ trích; GVCN = Số lớp * Mức chi 1 lớp
    values.so_lop_gvcn = Math.round(values.so_lop_gvcn);
    values.ty_le_hoa_don = Math.round((100 - values.ty_le_trich) * 100) / 100;
    values.tien_gvcn = Math.round(values.so_lop_gvcn * values.muc_gvcn_lop);

    const user = currentUser(req);
    const existing = await KeToanKinhPhiThietLap.findOne({
        where: { nam_hoc: namHoc, loai_hoat_dong: activity },
    });
    if (existing) {
        await existing.update({
            ...values,
            updated_by_id: user.id,
            updated_by_name: user.name,
        });
    } else {
        await KeToanKinhPhiThietLap.create({
            nam_hoc: namHoc,
            loai_hoat_dong: activity,
            ...values,
            updated_by_id: user.id,
            updated_by_name: user.name,
        });
    }

    let syncedCount = 0;
    if (req.body.cap_nhat_dot_dang_nhap !== false) {
        const openPeriods = await KeToanKinhPhiKy.findAll({
            where: { nam_hoc: namHoc, loai_hoat_dong: activity, trang_thai: 'nhap' },
        });
        for (const p of openPeriods) {
            const dotNum = Number(p.dot_thu) || 1;
            const isSupplementary = dotNum >= 2;
            const isHalfMonth5 =
                Number(p.thang) === 5 &&
                Math.abs(Number(p.don_gia) - Math.round(Number(p.don_gia))) === 0 &&
                Number(p.don_gia) < values.don_gia * 0.75;
            await p.update({
                don_gia: isHalfMonth5 ? Math.round(values.don_gia / 2) : values.don_gia,
                ty_le_trich: values.ty_le_trich,
                ty_le_hoa_don: values.ty_le_hoa_don,
                ty_le_thue_tndn: values.ty_le_thue_tndn,
                ty_le_csvc: values.ty_le_csvc,
                tien_to_truong: isSupplementary ? 0 : values.tien_to_truong,
                tien_gvcn: isSupplementary ? 0 : values.tien_gvcn,
                updated_by_id: user.id,
                updated_by_name: user.name,
            });
            syncedCount += 1;
        }
    }

    await audit(
        req,
        'CAP_NHAT_THIET_LAP_KINH_PHI',
        `Cập nhật thiết lập năm học ${namHoc} (${ACTIVITY_CONFIG[activity].shortLabel}): ĐG ${values.don_gia.toLocaleString('vi-VN')}đ, Trích ${values.ty_le_trich}%, HĐ ${values.ty_le_hoa_don}%`
    );

    const activities = await getActivitySettingsMap(namHoc);
    return res.json({
        ok: true,
        nam_hoc: namHoc,
        activities,
        synced_periods: syncedCount,
    });
});

router.get('/tong-quan', financeOnly, async (req, res) => {
    await ensureThietLapTable();
    const where = {};
    if (req.query.nam_hoc) where.nam_hoc = String(req.query.nam_hoc);
    if (ACTIVITY_CONFIG[req.query.loai_hoat_dong]) where.loai_hoat_dong = req.query.loai_hoat_dong;
    if (req.query.thang) where.thang = Number(req.query.thang);
    const periods = await KeToanKinhPhiKy.findAll({
        where,
        include: [
            { model: KeToanKinhPhiKhoanThu, as: 'khoan_thu', required: false },
            {
                model: KeToanKinhPhiBangChi,
                as: 'bang_chi',
                required: false,
                include: [{ model: KeToanKinhPhiNguoiNhan, as: 'nguoi_nhan', attributes: ['he_so', 'so_tien'], required: false }],
            },
        ],
        order: [['nam', 'ASC'], ['thang', 'ASC'], ['id', 'ASC']],
    });
    const rows = sortPeriodsBySchoolMonth(periods.map(serializePeriod));
    const sumFields = [
        'so_giao_dich',
        'so_hoc_sinh',
        'doanh_thu',
        'trich_giu_lai',
        'hoa_don',
        'thue_tndn',
        'co_so_vat_chat',
        'tien_to_truong',
        'tien_gvcn',
        'quy_bql',
        'tong_chi_ke_hoach',
        'da_lap_bang_chi',
        'con_lai_chua_chi',
    ];
    const totals = rows.reduce((acc, row) => {
        const key = row.loai_hoat_dong;
        if (!acc[key]) {
            acc[key] = sumFields.reduce((obj, f) => ({ ...obj, [f]: 0 }), {});
        }
        sumFields.forEach((field) => {
            acc[key][field] += asMoney(row.tong_hop[field]);
        });
        return acc;
    }, {});
    return res.json({ ok: true, rows, totals });
});

router.get('/ky', financeOnly, async (req, res) => {
    await ensureThietLapTable();
    const where = {};
    if (req.query.nam_hoc) where.nam_hoc = String(req.query.nam_hoc);
    if (ACTIVITY_CONFIG[req.query.loai_hoat_dong]) where.loai_hoat_dong = req.query.loai_hoat_dong;
    if (req.query.thang) where.thang = Number(req.query.thang);
    const periods = await KeToanKinhPhiKy.findAll({
        where,
        include: [
            { model: KeToanKinhPhiKhoanThu, as: 'khoan_thu', required: false },
            {
                model: KeToanKinhPhiBangChi,
                as: 'bang_chi',
                required: false,
                include: [{ model: KeToanKinhPhiNguoiNhan, as: 'nguoi_nhan', attributes: ['he_so', 'so_tien'], required: false }],
            },
        ],
        order: [['id', 'ASC']],
    });
    return res.json({ ok: true, data: sortPeriodsBySchoolMonth(periods.map(serializePeriod)) });
});

router.get('/ky/:id', financeOnly, async (req, res) => {
    const period = await loadPeriodWithData(req.params.id);
    if (!period) return res.status(404).json({ ok: false, error: 'Không tìm thấy đợt thu' });
    return res.json({ ok: true, data: serializePeriod(period) });
});

router.post('/ky', financeOnly, async (req, res) => {
    await ensureThietLapTable();
    const systemNamHoc = await getSystemNamHoc();
    const namHoc = req.body.nam_hoc || systemNamHoc;
    const activity = req.body.loai_hoat_dong;
    const thangNum = Number(req.body.thang);
    if (![1, 2, 3, 4, 5, 9, 10, 11, 12].includes(thangNum)) {
        return res.status(400).json({ ok: false, error: 'Vui lòng chọn tháng hợp lệ (Tháng 9 → Tháng 5)' });
    }

    // Tự động cộng 1 để xác định Đợt thu kế tiếp của tháng đó (D1 -> D2 -> D3...)
    const existingForMonth = await KeToanKinhPhiKy.findAll({
        where: { nam_hoc: namHoc, loai_hoat_dong: activity, thang: thangNum },
        attributes: ['id', 'dot_thu', 'ten_dot'],
        raw: true,
    });
    let maxDot = existingForMonth.length;
    existingForMonth.forEach((row) => {
        const d = Number(row.dot_thu) || 0;
        if (d > maxDot) maxDot = d;
        const m = String(row.ten_dot || '').match(/\(D(\d+)\)/i);
        if (m && parseInt(m[1], 10) > maxDot) maxDot = parseInt(m[1], 10);
    });
    const autoDot = maxDot + 1;
    const autoTenDot = formatBatchCode(thangNum, autoDot);

    const settingsMap = await getActivitySettingsMap(namHoc);
    const yearCfg = settingsMap[activity] || ACTIVITY_CONFIG[activity] || {};
    const isHalfMonth = thangNum === 5 && req.body.thu_nua_thang === true;

    const bodyWithYear = {
        ...yearCfg,
        ...req.body,
        nam_hoc: namHoc,
        thang: thangNum,
        dot_thu: autoDot,
        ten_dot: autoTenDot,
        ky_quyet_toan: req.body.ky_quyet_toan ? Number(req.body.ky_quyet_toan) : thangNum,
        don_gia: isHalfMonth ? Math.round((Number(yearCfg.don_gia) || 0) / 2) : yearCfg.don_gia,
        ty_le_trich: yearCfg.ty_le_trich,
        ty_le_hoa_don: yearCfg.ty_le_hoa_don,
        ty_le_thue_tndn: yearCfg.ty_le_thue_tndn,
        ty_le_csvc: yearCfg.ty_le_csvc,
        tien_to_truong: autoDot === 1 ? yearCfg.tien_to_truong : 0,
        tien_gvcn: autoDot === 1 ? yearCfg.tien_gvcn : 0,
    };
    const errors = validatePeriodPayload(bodyWithYear);
    if (errors.length) return res.status(400).json({ ok: false, errors, error: errors.join('; ') });
    const user = currentUser(req);
    const payload = periodPayload(bodyWithYear, user, yearCfg);
    payload.created_by_id = user.id;
    payload.created_by_name = user.name;
    const period = await KeToanKinhPhiKy.create(payload);
    await audit(req, 'TAO_DOT_KINH_PHI', `Tạo đợt ${period.ten_dot} - ${ACTIVITY_CONFIG[period.loai_hoat_dong].shortLabel} (${period.nam_hoc})`);
    return res.status(201).json({ ok: true, data: period });
});

router.patch('/ky/:id/nhap-nhanh', financeOnly, async (req, res) => {
    await ensureThietLapTable();
    const period = await loadPeriodWithData(req.params.id);
    if (!period) return res.status(404).json({ ok: false, error: 'Không tìm thấy đợt thu' });
    if (period.trang_thai === 'da_chot') {
        return res.status(423).json({ ok: false, error: 'Đợt đã chốt sổ, không thể chỉnh sửa' });
    }
    const user = currentUser(req);
    const updates = { updated_by_id: user.id, updated_by_name: user.name };
    if (req.body.so_hs_thu_cong !== undefined) {
        const hs = Math.round(Number(req.body.so_hs_thu_cong) || 0);
        if (hs <= 0) {
            return res.status(400).json({ ok: false, error: 'Số lượng học sinh phải lớn hơn 0' });
        }
        updates.so_hs_thu_cong = hs;
    }
    if (req.body.doanh_thu_thu_cong !== undefined) {
        updates.doanh_thu_thu_cong = Math.max(0, asMoney(req.body.doanh_thu_thu_cong));
    }
    if (req.body.ghi_chu !== undefined) {
        updates.ghi_chu = String(req.body.ghi_chu || '').trim();
    }
    if (req.body.ngay_hoa_don !== undefined) {
        updates.ngay_hoa_don = normalizeDate(req.body.ngay_hoa_don) || null;
    }
    if (req.body.ky_quyet_toan !== undefined) {
        const kqt = Number(req.body.ky_quyet_toan);
        if ([1, 2, 3, 4, 5, 9, 10, 11, 12].includes(kqt)) updates.ky_quyet_toan = kqt;
    }
    await period.update(updates);
    const reloaded = await loadPeriodWithData(period.id);
    return res.json({ ok: true, data: serializePeriod(reloaded) });
});

router.put('/ky/:id', financeOnly, async (req, res) => {
    await ensureThietLapTable();
    const period = await KeToanKinhPhiKy.findByPk(req.params.id);
    if (!period) return res.status(404).json({ ok: false, error: 'Không tìm thấy đợt thu' });
    if (period.trang_thai === 'da_chot') return res.status(423).json({ ok: false, error: 'Đợt đã chốt, không thể chỉnh sửa' });

    const oldJson = period.toJSON();
    const namHoc = oldJson.nam_hoc || (await getSystemNamHoc());
    const activity = oldJson.loai_hoat_dong;
    const thangNum = req.body.thang !== undefined ? Number(req.body.thang) : Number(oldJson.thang);
    if (![1, 2, 3, 4, 5, 9, 10, 11, 12].includes(thangNum)) {
        return res.status(400).json({ ok: false, error: 'Vui lòng chọn tháng hợp lệ (Tháng 9 → Tháng 5)' });
    }

    let dotThu = Number(oldJson.dot_thu) || 1;
    if (thangNum !== Number(oldJson.thang)) {
        const existingForMonth = await KeToanKinhPhiKy.findAll({
            where: {
                nam_hoc: namHoc,
                loai_hoat_dong: activity,
                thang: thangNum,
                id: { [Op.ne]: period.id },
            },
            attributes: ['id', 'dot_thu', 'ten_dot'],
            raw: true,
        });
        let maxDot = existingForMonth.length;
        existingForMonth.forEach((row) => {
            const d = Number(row.dot_thu) || 0;
            if (d > maxDot) maxDot = d;
            const m = String(row.ten_dot || '').match(/\(D(\d+)\)/i);
            if (m && parseInt(m[1], 10) > maxDot) maxDot = parseInt(m[1], 10);
        });
        dotThu = maxDot + 1;
    }

    const settingsMap = await getActivitySettingsMap(namHoc);
    const yearCfg = settingsMap[activity] || ACTIVITY_CONFIG[activity] || {};
    const basePrice = Number(yearCfg.don_gia) || Number(oldJson.don_gia) || 0;
    const isHalfMonth =
        thangNum === 5 &&
        (req.body.thu_nua_thang !== undefined
            ? Boolean(req.body.thu_nua_thang)
            : Number(oldJson.don_gia) > 0 && Number(oldJson.don_gia) < basePrice * 0.75);

    const merged = {
        ...oldJson,
        ...req.body,
        nam_hoc: namHoc,
        loai_hoat_dong: activity,
        thang: thangNum,
        dot_thu: dotThu,
        ten_dot: formatBatchCode(thangNum, dotThu),
        ky_quyet_toan: req.body.ky_quyet_toan ? Number(req.body.ky_quyet_toan) : (oldJson.ky_quyet_toan || thangNum),
        don_gia: isHalfMonth ? Math.round(basePrice / 2) : basePrice,
        ty_le_trich: yearCfg.ty_le_trich,
        ty_le_hoa_don: yearCfg.ty_le_hoa_don,
        ty_le_thue_tndn: yearCfg.ty_le_thue_tndn,
        ty_le_csvc: yearCfg.ty_le_csvc,
        tien_to_truong: dotThu === 1 ? yearCfg.tien_to_truong : 0,
        tien_gvcn: dotThu === 1 ? yearCfg.tien_gvcn : 0,
    };
    const errors = validatePeriodPayload(merged);
    if (errors.length) return res.status(400).json({ ok: false, errors, error: errors.join('; ') });
    await period.update(periodPayload(merged, currentUser(req), oldJson));
    await audit(req, 'CAP_NHAT_DOT_KINH_PHI', `Cập nhật ${period.ten_dot} (ID ${period.id})`);
    return res.json({ ok: true, data: period });
});

router.delete('/ky/:id', financeOnly, async (req, res) => {
    const period = await KeToanKinhPhiKy.findByPk(req.params.id);
    if (!period) return res.status(404).json({ ok: false, error: 'Không tìm thấy đợt thu' });
    if (period.trang_thai === 'da_chot') return res.status(423).json({ ok: false, error: 'Đợt đã chốt, không thể xóa' });
    const name = period.ten_dot;
    await period.destroy();
    await audit(req, 'XOA_DOT_KINH_PHI', `Xóa đợt ${name} (ID ${req.params.id})`);
    return res.json({ ok: true });
});

router.post('/ky/:id/chot', financeOnly, async (req, res) => {
    const period = await KeToanKinhPhiKy.findByPk(req.params.id);
    if (!period) return res.status(404).json({ ok: false, error: 'Không tìm thấy đợt thu' });
    const user = currentUser(req);
    const lock = req.body.chot !== false;
    await period.update({
        trang_thai: lock ? 'da_chot' : 'nhap',
        ngay_chot: lock ? new Date() : null,
        nguoi_chot_id: lock ? user.id : null,
        nguoi_chot_ten: lock ? user.name : null,
        updated_by_id: user.id,
        updated_by_name: user.name,
    });
    await audit(req, lock ? 'CHOT_DOT_KINH_PHI' : 'MO_KHOA_DOT_KINH_PHI', `${lock ? 'Chốt' : 'Mở khóa'} đợt ${period.ten_dot}`);
    return res.json({ ok: true, data: period });
});

router.get('/ky/:id/khoan-thu', financeOnly, async (req, res) => {
    const period = await KeToanKinhPhiKy.findByPk(req.params.id);
    if (!period) return res.status(404).json({ ok: false, error: 'Không tìm thấy đợt thu' });
    const page = Math.max(1, Number(req.query.page) || 1);
    const pageSize = Math.min(200, Math.max(10, Number(req.query.page_size) || 50));
    const where = { ky_id: period.id };
    if (req.query.search) {
        const term = `%${String(req.query.search).trim()}%`;
        where[Op.or] = [
            { ma_hoc_sinh: { [Op.iLike]: term } },
            { ho_ten: { [Op.iLike]: term } },
            { lop: { [Op.iLike]: term } },
            { so_chung_tu: { [Op.iLike]: term } },
        ];
    }
    const result = await KeToanKinhPhiKhoanThu.findAndCountAll({
        where,
        order: [['ngay_thu', 'DESC'], ['id', 'DESC']],
        limit: pageSize,
        offset: (page - 1) * pageSize,
    });
    const all = await KeToanKinhPhiKhoanThu.findAll({ where: { ky_id: period.id }, attributes: ['ma_hoc_sinh', 'so_tien'], raw: true });
    return res.json({
        ok: true,
        data: result.rows,
        pagination: { page, page_size: pageSize, total: result.count, total_pages: Math.ceil(result.count / pageSize) },
        tong_hop: calculatePeriodSummary(period.toJSON(), all, 0),
        locked: period.trang_thai === 'da_chot',
    });
});

router.post('/ky/:id/khoan-thu', financeOnly, async (req, res) => {
    const period = await KeToanKinhPhiKy.findByPk(req.params.id);
    if (!period) return res.status(404).json({ ok: false, error: 'Không tìm thấy đợt thu' });
    if (period.trang_thai === 'da_chot') return res.status(423).json({ ok: false, error: 'Đợt đã chốt' });
    const { cleaned, errors } = validateTransactionRow(req.body);
    if (errors.length) return res.status(400).json({ ok: false, errors, error: errors.join('; ') });
    const duplicate = await KeToanKinhPhiKhoanThu.findOne({ where: { ky_id: period.id, chu_ky_nguon: cleaned.chu_ky_nguon } });
    if (duplicate) return res.status(409).json({ ok: false, error: 'Khoản thu đã tồn tại trong đợt này' });
    const user = currentUser(req);
    const row = await KeToanKinhPhiKhoanThu.create({
        ...cleaned,
        ky_id: period.id,
        created_by_id: user.id,
        created_by_name: user.name,
        updated_by_id: user.id,
        updated_by_name: user.name,
    });
    await audit(req, 'THEM_KHOAN_THU_KINH_PHI', `Thêm khoản thu ${cleaned.ma_hoc_sinh} - ${cleaned.so_tien.toLocaleString('vi-VN')}đ vào ${period.ten_dot}`);
    return res.status(201).json({ ok: true, data: row });
});

router.put('/khoan-thu/:id', financeOnly, async (req, res) => {
    const row = await KeToanKinhPhiKhoanThu.findByPk(req.params.id, { include: [{ model: KeToanKinhPhiKy, as: 'ky' }] });
    if (!row) return res.status(404).json({ ok: false, error: 'Không tìm thấy khoản thu' });
    if (row.ky?.trang_thai === 'da_chot') return res.status(423).json({ ok: false, error: 'Đợt đã chốt' });
    const { cleaned, errors } = validateTransactionRow({ ...row.toJSON(), ...req.body });
    if (errors.length) return res.status(400).json({ ok: false, errors, error: errors.join('; ') });
    const duplicate = await KeToanKinhPhiKhoanThu.findOne({
        where: { ky_id: row.ky_id, chu_ky_nguon: cleaned.chu_ky_nguon, id: { [Op.ne]: row.id } },
    });
    if (duplicate) return res.status(409).json({ ok: false, error: 'Dữ liệu sau chỉnh sửa bị trùng' });
    const user = currentUser(req);
    await row.update({ ...cleaned, updated_by_id: user.id, updated_by_name: user.name });
    await audit(req, 'SUA_KHOAN_THU_KINH_PHI', `Sửa khoản thu ID ${row.id} trong đợt ID ${row.ky_id}`);
    return res.json({ ok: true, data: row });
});

router.delete('/khoan-thu/:id', financeOnly, async (req, res) => {
    const row = await KeToanKinhPhiKhoanThu.findByPk(req.params.id, { include: [{ model: KeToanKinhPhiKy, as: 'ky' }] });
    if (!row) return res.status(404).json({ ok: false, error: 'Không tìm thấy khoản thu' });
    if (row.ky?.trang_thai === 'da_chot') return res.status(423).json({ ok: false, error: 'Đợt đã chốt' });
    await row.destroy();
    await audit(req, 'XOA_KHOAN_THU_KINH_PHI', `Xóa khoản thu ID ${req.params.id} trong đợt ID ${row.ky_id}`);
    return res.json({ ok: true });
});

router.post('/ky/:id/import/preview', financeOnly, async (req, res) => {
    const period = await KeToanKinhPhiKy.findByPk(req.params.id);
    if (!period) return res.status(404).json({ ok: false, error: 'Không tìm thấy đợt thu' });
    if (period.trang_thai === 'da_chot') return res.status(423).json({ ok: false, error: 'Đợt đã chốt' });
    const input = Array.isArray(req.body.rows) ? req.body.rows.slice(0, 10000) : [];
    if (!input.length) return res.status(400).json({ ok: false, error: 'File không có dòng dữ liệu hợp lệ' });
    const parsed = input.map((row, index) => {
        const result = validateTransactionRow(row);
        return { ...result.cleaned, _row_index: index, _errors: result.errors, _duplicate_file: false, _duplicate_db: false };
    });
    const seen = new Set();
    parsed.forEach((row) => {
        if (seen.has(row.chu_ky_nguon)) row._duplicate_file = true;
        seen.add(row.chu_ky_nguon);
    });
    const existing = await KeToanKinhPhiKhoanThu.findAll({
        where: { ky_id: period.id, chu_ky_nguon: { [Op.in]: Array.from(seen) } },
        attributes: ['chu_ky_nguon'],
        raw: true,
    });
    const existingSet = new Set(existing.map((row) => row.chu_ky_nguon));
    parsed.forEach((row) => { row._duplicate_db = existingSet.has(row.chu_ky_nguon); });
    const stats = {
        total: parsed.length,
        valid: parsed.filter((row) => row._errors.length === 0 && !row._duplicate_file && !row._duplicate_db).length,
        invalid: parsed.filter((row) => row._errors.length > 0).length,
        duplicate_file: parsed.filter((row) => row._duplicate_file).length,
        duplicate_db: parsed.filter((row) => row._duplicate_db).length,
    };
    return res.json({ ok: true, rows: parsed, stats });
});

router.post('/ky/:id/import/confirm', financeOnly, async (req, res) => {
    const period = await KeToanKinhPhiKy.findByPk(req.params.id);
    if (!period) return res.status(404).json({ ok: false, error: 'Không tìm thấy đợt thu' });
    if (period.trang_thai === 'da_chot') return res.status(423).json({ ok: false, error: 'Đợt đã chốt' });
    const input = Array.isArray(req.body.rows) ? req.body.rows.slice(0, 10000) : [];
    const user = currentUser(req);
    const candidates = [];
    const seen = new Set();
    let invalid = 0;
    let duplicateFile = 0;
    input.forEach((raw) => {
        const { cleaned, errors } = validateTransactionRow(raw);
        if (errors.length) { invalid += 1; return; }
        if (seen.has(cleaned.chu_ky_nguon)) { duplicateFile += 1; return; }
        seen.add(cleaned.chu_ky_nguon);
        candidates.push(cleaned);
    });
    const existing = await KeToanKinhPhiKhoanThu.findAll({
        where: { ky_id: period.id, chu_ky_nguon: { [Op.in]: candidates.map((r) => r.chu_ky_nguon) } },
        attributes: ['chu_ky_nguon'],
        raw: true,
    });
    const existingSet = new Set(existing.map((row) => row.chu_ky_nguon));
    const toCreate = candidates.filter((row) => !existingSet.has(row.chu_ky_nguon));
    if ((invalid || duplicateFile || existing.length) && req.body.xac_nhan_bo_qua_loi !== true) {
        return res.status(409).json({
            ok: false,
            error: 'Dữ liệu có dòng lỗi hoặc trùng. Cần xác nhận bỏ qua trước khi nhập.',
            stats: { invalid, duplicate_file: duplicateFile, duplicate_db: existing.length, ready: toCreate.length },
        });
    }
    await KeToanKinhPhiKhoanThu.bulkCreate(toCreate.map((row) => ({
        ...row,
        ky_id: period.id,
        created_by_id: user.id,
        created_by_name: user.name,
        updated_by_id: user.id,
        updated_by_name: user.name,
    })));
    await audit(req, 'IMPORT_KHOAN_THU_KINH_PHI', `Nhập ${toCreate.length} khoản thu vào ${period.ten_dot}; bỏ qua ${invalid + duplicateFile + existing.length} dòng lỗi/trùng`);
    return res.json({
        ok: true,
        message: `Đã nhập ${toCreate.length} dòng`,
        stats: { inserted: toCreate.length, invalid, duplicate_file: duplicateFile, duplicate_db: existing.length },
    });
});

async function computeSheetBqlPool(sheetJson) {
    const kyIds = Array.isArray(sheetJson.danh_sach_ky_id) && sheetJson.danh_sach_ky_id.length
        ? sheetJson.danh_sach_ky_id.map(Number).filter(Boolean)
        : [Number(sheetJson.ky_id)].filter(Boolean);
    if (!kyIds.length) return { pool: 0, periods: [] };
    const periods = await KeToanKinhPhiKy.findAll({
        where: { id: { [Op.in]: kyIds } },
        include: [{ model: KeToanKinhPhiKhoanThu, as: 'khoan_thu', required: false }],
    });
    const sorted = sortPeriodsBySchoolMonth(periods.map((p) => p.toJSON()));
    const pool = sorted.reduce((sum, p) => {
        const s = calculatePeriodSummary(p, p.khoan_thu || [], 0);
        return sum + asMoney(s.quy_bql);
    }, 0);
    return { pool, periods: sorted };
}

router.get('/bang-chi', financeOnly, async (req, res) => {
    await ensureThietLapTable();
    const where = {};
    if (req.query.ky_id) where.ky_id = Number(req.query.ky_id);
    if (req.query.loai_bang) where.loai_bang = String(req.query.loai_bang);
    const periodsWhere = {};
    if (req.query.nam_hoc) periodsWhere.nam_hoc = String(req.query.nam_hoc);
    if (ACTIVITY_CONFIG[req.query.loai_hoat_dong]) periodsWhere.loai_hoat_dong = req.query.loai_hoat_dong;
    if (req.query.thang) periodsWhere.thang = Number(req.query.thang);
    const rows = await KeToanKinhPhiBangChi.findAll({
        where,
        include: [
            { model: KeToanKinhPhiKy, as: 'ky', where: periodsWhere, required: Object.keys(periodsWhere).length > 0 },
            { model: KeToanKinhPhiNguoiNhan, as: 'nguoi_nhan', required: false },
        ],
        order: [['id', 'DESC'], [{ model: KeToanKinhPhiNguoiNhan, as: 'nguoi_nhan' }, 'stt', 'ASC']],
    });
    return res.json({ ok: true, data: rows });
});

router.get('/bang-chi/:id', financeOnly, async (req, res) => {
    await ensureThietLapTable();
    const sheet = await KeToanKinhPhiBangChi.findByPk(req.params.id, {
        include: [
            { model: KeToanKinhPhiKy, as: 'ky' },
            { model: KeToanKinhPhiNguoiNhan, as: 'nguoi_nhan' },
        ],
        order: [[{ model: KeToanKinhPhiNguoiNhan, as: 'nguoi_nhan' }, 'stt', 'ASC']],
    });
    if (!sheet) return res.status(404).json({ ok: false, error: 'Không tìm thấy bảng chi' });
    const sheetJson = sheet.toJSON();
    const { pool, periods } = await computeSheetBqlPool(sheetJson);

    // Tự động lấy danh sách GVCN mới nhất trực tiếp từ CSDL cho bảng chi chưa chốt sổ
    if (sheetJson.trang_thai !== 'da_chot' && sheetJson.loai_bang === 'bql' && periods.length) {
        const unified = await buildUnifiedPayoutRows(periods, sheetJson.nguoi_nhan || []);
        return res.json({
            ok: true,
            data: {
                ...sheetJson,
                nguoi_nhan: unified.rows,
                tong_tien: unified.tong_tien,
                _quy_bql: pool,
                danh_sach_ten_dot: periods.map((p) => p.ten_dot),
            },
        });
    }

    return res.json({
        ok: true,
        data: {
            ...sheetJson,
            _quy_bql: pool,
            danh_sach_ten_dot: periods.map((p) => p.ten_dot),
        },
    });
});

function resolvePeriodCalendarMonthYear(period) {
    const m = Number(period?.thang) || 9;
    const parts = String(period?.nam_hoc || '2026-2027').split('-');
    const startY = parseInt(parts[0], 10) || new Date().getFullYear();
    const endY = parseInt(parts[1], 10) || startY + 1;
    const y = Number(period?.nam) || (m >= 9 ? startY : endY);
    return `${String(m).padStart(2, '0')}/${y}`;
}

function formatOfficialPayoutTitle(sortedPeriods = []) {
    const primary = sortedPeriods[0] || {};
    const act = primary.loai_hoat_dong;
    const prefix =
        act === 'tieng_anh'
            ? 'CHI HỖ TRỢ BAN QUẢN LÝ TỔ CHỨC HỌC TIẾNG ANH VỚI NGƯỜI NƯỚC NGOÀI'
            : act === 'ai'
            ? 'CHI HỖ TRỢ BAN QUẢN LÝ CHƯƠNG TRÌNH TRÍ TUỆ NHÂN TẠO (AI)'
            : 'CHI HỖ TRỢ BAN QUẢN LÝ CÂU LẠC BỘ BÓNG BÀN';
    const monthTags = Array.from(new Set(sortedPeriods.map(resolvePeriodCalendarMonthYear)));
    const allSupplementary = sortedPeriods.every(
        (p) => (Number(p.dot_thu) || 1) > 1 && Number(p.tien_gvcn || 0) === 0
    );
    const dotSuffix =
        allSupplementary && sortedPeriods.length === 1
            ? ` (ĐỢT ${Number(primary.dot_thu) || 2})`
            : '';
    return `${prefix} THÁNG ${monthTags.join(', ')}${dotSuffix}`;
}

async function buildUnifiedPayoutRows(sortedPeriods = [], existingRows = null) {
    const primary = sortedPeriods[0] || {};
    const activity = primary.loai_hoat_dong || 'bong_ban';
    const [bankByName, settingsMap, bqlCfg] = await Promise.all([
        buildPersonBankLookup(),
        getActivitySettingsMap(primary.nam_hoc),
        getBqlConfigForYear(primary.nam_hoc),
    ]);
    const yearCfg = settingsMap[activity] || ACTIVITY_CONFIG[activity] || {};

    let totalBqlPool = 0;
    let totalTienToTruong = 0;
    let totalTienGvcn = 0;
    let mainPeriodsCount = 0;

    sortedPeriods.forEach((p) => {
        const s = calculatePeriodSummary(p, p.khoan_thu || [], 0);
        totalBqlPool += asMoney(s.quy_bql);
        totalTienToTruong += asMoney(s.tien_to_truong);
        totalTienGvcn += asMoney(s.tien_gvcn);
        if (asMoney(s.tien_gvcn) > 0) mainPeriodsCount += 1;
    });

    const isGvcnRow = (r) =>
        (Number(r.he_so) || 0) === 0 &&
        (String(r.nhiem_vu || '').toUpperCase().includes('GVCN') ||
            /^\d{1,2}[A-Za-z]+\d*$/.test(String(r.ma_nhan_su || '').trim()));
    const isSubjectLeadRow = (r) =>
        (Number(r.he_so) || 0) === 0 &&
        !isGvcnRow(r) &&
        (String(r.ma_nhan_su || '').trim().toUpperCase() === 'TT' ||
            String(r.nhiem_vu || '').toLowerCase().includes('tổ trưởng'));

    const bqlBase =
        Array.isArray(existingRows) && existingRows.some((r) => (Number(r.he_so) || 0) > 0)
            ? existingRows.filter((r) => (Number(r.he_so) || 0) > 0)
            : bqlCfg.danh_sach_bql.map((m) => ({
                ...m,
                so_tai_khoan: m.so_tai_khoan || bankByName[normalizePersonKey(m.ho_ten)] || '',
            }));

    const combinedRaw = [...bqlBase];

    if (totalTienToTruong > 0) {
        const existingTt = Array.isArray(existingRows) ? existingRows.find(isSubjectLeadRow) : null;
        const defLead = bqlCfg.to_truong_bm?.[activity] || SUBJECT_LEADS[activity] || SUBJECT_LEADS.bong_ban;
        const leadName = existingTt?.ho_ten || defLead.ho_ten;
        combinedRaw.push({
            ma_nhan_su: existingTt?.ma_nhan_su || 'TT',
            ho_ten: leadName,
            nhiem_vu: existingTt?.nhiem_vu || defLead.nhiem_vu,
            so_tai_khoan:
                existingTt?.so_tai_khoan ||
                bankByName[normalizePersonKey(leadName)] ||
                defLead.so_tai_khoan ||
                '',
            he_so: 0,
            so_tien: Math.round(totalTienToTruong),
            ghi_chu: existingTt?.ghi_chu || '',
        });
    }

    let gvcnCount = 0;
    if (totalTienGvcn > 0) {
        const gvcnList = await getLiveGvcnList(primary.nam_hoc, primary.thang);
        gvcnCount = gvcnList.length;
        const roundedTotalGvcn = Math.round(totalTienGvcn);
        const perClass =
            gvcnList.length > 0 && roundedTotalGvcn % gvcnList.length === 0
                ? Math.round(roundedTotalGvcn / gvcnList.length)
                : Math.round((Number(yearCfg.muc_gvcn_lop) || 150000) * Math.max(1, mainPeriodsCount));

        gvcnList.forEach((g) => {
            combinedRaw.push({
                ma_nhan_su: String(g.lop || '').trim(),
                ho_ten: String(g.ho_ten || '').trim(),
                nhiem_vu: 'GVCN QLHS',
                so_tai_khoan: String(g.so_tai_khoan || '').trim(),
                he_so: 0,
                so_tien: perClass,
                ghi_chu: '',
            });
        });
    }

    // Giữ lại các dòng hỗ trợ cố định khác (nếu người dùng tự thêm dòng ngoài BQL/TT/GVCN)
    if (Array.isArray(existingRows)) {
        existingRows
            .filter((r) => (Number(r.he_so) || 0) === 0 && !isGvcnRow(r) && !isSubjectLeadRow(r))
            .forEach((extra) => combinedRaw.push(extra));
    }

    const calc = calculatePayoutRows(Math.max(0, totalBqlPool), combinedRaw);
    return {
        pool: Math.max(0, totalBqlPool),
        gvcn_count: gvcnCount,
        ...calc,
    };
}

router.post('/ky/:id/bang-chi/tao', financeOnly, async (req, res) => {
    await ensureThietLapTable();
    const rawIds = Array.isArray(req.body.ky_ids) && req.body.ky_ids.length
        ? req.body.ky_ids
        : [req.params.id];
    const selectedIds = Array.from(new Set(rawIds.map((v) => Number(v)).filter((v) => v > 0)));
    if (!selectedIds.length) {
        return res.status(400).json({ ok: false, error: 'Vui lòng chọn ít nhất 1 kỳ thu' });
    }

    const periodsModels = await KeToanKinhPhiKy.findAll({
        where: { id: { [Op.in]: selectedIds } },
        include: [{ model: KeToanKinhPhiKhoanThu, as: 'khoan_thu', required: false }],
    });
    if (!periodsModels.length) {
        return res.status(404).json({ ok: false, error: 'Không tìm thấy kỳ thu đã chọn' });
    }
    const sortedPeriods = sortPeriodsBySchoolMonth(periodsModels.map((p) => p.toJSON()));
    const primaryPeriod = sortedPeriods[0];
    const sameAct = sortedPeriods.every((p) => p.loai_hoat_dong === primaryPeriod.loai_hoat_dong);
    if (!sameAct) {
        return res.status(400).json({ ok: false, error: 'Các kỳ thu gộp chung bảng chi phải thuộc cùng một hoạt động' });
    }

    // Không cho phép chọn lại kỳ thu đã lập bảng chi
    const existingSheets = await KeToanKinhPhiBangChi.findAll({
        include: [
            {
                model: KeToanKinhPhiKy,
                as: 'ky',
                where: { nam_hoc: primaryPeriod.nam_hoc, loai_hoat_dong: primaryPeriod.loai_hoat_dong },
                required: true,
            },
        ],
    });
    const usedIds = new Set();
    existingSheets.forEach((s) => {
        const sj = s.toJSON();
        if (sj.ky_id) usedIds.add(Number(sj.ky_id));
        if (Array.isArray(sj.danh_sach_ky_id)) {
            sj.danh_sach_ky_id.forEach((id) => usedIds.add(Number(id)));
        }
    });
    const duplicated = sortedPeriods.filter((p) => usedIds.has(Number(p.id)));
    if (duplicated.length) {
        return res.status(409).json({
            ok: false,
            error: `Kỳ thu ${duplicated.map((d) => d.ten_dot).join(', ')} đã được lập bảng chi trước đó`,
        });
    }

    const unified = await buildUnifiedPayoutRows(sortedPeriods);
    const members = unified.rows;
    const user = currentUser(req);
    const periodLabels = sortedPeriods.map((p) => p.ten_dot).join(', ');
    const requestedMonth = Number(req.body.thang_chi);
    const titleSeedPeriods =
        requestedMonth >= 1 && requestedMonth <= 12
            ? [{ ...primaryPeriod, thang: requestedMonth }, ...sortedPeriods.slice(1)]
            : sortedPeriods;
    const title = String(req.body.ten_bang || formatOfficialPayoutTitle(titleSeedPeriods)).trim();

    const result = await sequelize.transaction(async (transaction) => {
        const sheet = await KeToanKinhPhiBangChi.create({
            ky_id: primaryPeriod.id,
            danh_sach_ky_id: sortedPeriods.map((p) => p.id),
            loai_bang: 'bql',
            ten_bang: title,
            ngay_lap: normalizeDate(req.body.ngay_lap) || new Date().toISOString().slice(0, 10),
            tong_tien: members.reduce((sum, row) => sum + asMoney(row.so_tien), 0),
            ghi_chu: String(req.body.ghi_chu || ''),
            created_by_id: user.id,
            created_by_name: user.name,
            updated_by_id: user.id,
            updated_by_name: user.name,
        }, { transaction });
        if (members.length) {
            await KeToanKinhPhiNguoiNhan.bulkCreate(members.map((row, index) => ({
                bang_chi_id: sheet.id,
                stt: index + 1,
                ma_nhan_su: String(row.ma_nhan_su || ''),
                ho_ten: row.ho_ten,
                nhiem_vu: row.nhiem_vu || '',
                so_tai_khoan: String(row.so_tai_khoan || ''),
                he_so: Number(row.he_so) || 0,
                ngay_cong_chuan: parseNullableNumber(row.ngay_cong_chuan),
                ngay_huong: parseNullableNumber(row.ngay_huong),
                tien_dieu_chinh: asMoney(row.tien_dieu_chinh),
                so_tien: asMoney(row.so_tien),
                ghi_chu: row.ghi_chu || '',
            })), { transaction });
        }
        return sheet;
    });
    await audit(req, 'TAO_BANG_CHI_KINH_PHI', `Tạo bảng chi "${title}" từ kỳ ${periodLabels} (${members.length} người nhận)`);
    return res.status(201).json({ ok: true, data: result });
});

router.post('/bang-chi/:id/dong-bo-gvcn', financeOnly, async (req, res) => {
    await ensureThietLapTable();
    const sheet = await KeToanKinhPhiBangChi.findByPk(req.params.id, {
        include: [
            { model: KeToanKinhPhiKy, as: 'ky' },
            { model: KeToanKinhPhiNguoiNhan, as: 'nguoi_nhan' },
        ],
        order: [[{ model: KeToanKinhPhiNguoiNhan, as: 'nguoi_nhan' }, 'stt', 'ASC']],
    });
    if (!sheet) return res.status(404).json({ ok: false, error: 'Không tìm thấy bảng chi' });
    if (sheet.trang_thai === 'da_chot') return res.status(423).json({ ok: false, error: 'Bảng chi đã chốt sổ' });

    const sheetJson = sheet.toJSON();
    const { periods } = await computeSheetBqlPool(sheetJson);
    if (!periods.length) {
        return res.status(400).json({ ok: false, error: 'Không tìm thấy kỳ thu liên kết với bảng chi' });
    }

    const inputRows = Array.isArray(req.body?.rows) ? req.body.rows : (sheetJson.nguoi_nhan || []);
    const unified = await buildUnifiedPayoutRows(periods, inputRows);
    const calculated = unified.rows;
    const user = currentUser(req);

    await sequelize.transaction(async (transaction) => {
        await KeToanKinhPhiNguoiNhan.destroy({ where: { bang_chi_id: sheet.id }, transaction });
        if (calculated.length) {
            await KeToanKinhPhiNguoiNhan.bulkCreate(calculated.map((row, index) => ({
                bang_chi_id: sheet.id,
                stt: index + 1,
                ma_nhan_su: String(row.ma_nhan_su || '').trim(),
                ho_ten: String(row.ho_ten || '').trim(),
                nhiem_vu: String(row.nhiem_vu || '').trim(),
                so_tai_khoan: String(row.so_tai_khoan || '').trim(),
                he_so: Math.max(0, Number(row.he_so) || 0),
                ngay_cong_chuan: parseNullableNumber(row.ngay_cong_chuan),
                ngay_huong: parseNullableNumber(row.ngay_huong),
                tien_dieu_chinh: asMoney(row.tien_dieu_chinh),
                so_tien: asMoney(row.so_tien),
                ghi_chu: String(row.ghi_chu || '').trim(),
            })), { transaction });
        }
        await sheet.update({
            tong_tien: calculated.reduce((sum, row) => sum + asMoney(row.so_tien), 0),
            updated_by_id: user.id,
            updated_by_name: user.name,
        }, { transaction });
    });

    const updated = await KeToanKinhPhiBangChi.findByPk(sheet.id, {
        include: [
            { model: KeToanKinhPhiKy, as: 'ky' },
            { model: KeToanKinhPhiNguoiNhan, as: 'nguoi_nhan' },
        ],
        order: [[{ model: KeToanKinhPhiNguoiNhan, as: 'nguoi_nhan' }, 'stt', 'ASC']],
    });
    await audit(req, 'DONG_BO_GVCN_BANG_CHI_KINH_PHI', `Đồng bộ danh sách GVCN (${unified.gvcn_count} lớp) từ Thống kê chi trả vào bảng chi ID ${sheet.id}`);
    return res.json({
        ok: true,
        gvcn_count: unified.gvcn_count,
        data: {
            ...updated.toJSON(),
            _quy_bql: unified.pool,
            danh_sach_ten_dot: periods.map((p) => p.ten_dot),
        },
    });
});

router.put('/bang-chi/:id/luu-danh-sach', financeOnly, async (req, res) => {
    await ensureThietLapTable();
    const sheet = await KeToanKinhPhiBangChi.findByPk(req.params.id, { include: [{ model: KeToanKinhPhiKy, as: 'ky' }] });
    if (!sheet) return res.status(404).json({ ok: false, error: 'Không tìm thấy bảng chi' });
    if (sheet.trang_thai === 'da_chot') return res.status(423).json({ ok: false, error: 'Bảng chi đã chốt' });
    const rawRows = Array.isArray(req.body.rows) ? req.body.rows : [];
    const { pool } = await computeSheetBqlPool(sheet.toJSON());
    const calculated = sheet.loai_bang === 'bql'
        ? calculatePayoutRows(Math.max(0, pool), rawRows).rows
        : rawRows.filter((row) => String(row.ho_ten || '').trim()).map((row, index) => ({ ...row, stt: index + 1, so_tien: asMoney(row.so_tien) }));
    const user = currentUser(req);
    await sequelize.transaction(async (transaction) => {
        await KeToanKinhPhiNguoiNhan.destroy({ where: { bang_chi_id: sheet.id }, transaction });
        if (calculated.length) {
            await KeToanKinhPhiNguoiNhan.bulkCreate(calculated.map((row, index) => ({
                bang_chi_id: sheet.id,
                stt: index + 1,
                ma_nhan_su: String(row.ma_nhan_su || '').trim(),
                ho_ten: String(row.ho_ten || '').trim(),
                nhiem_vu: String(row.nhiem_vu || '').trim(),
                so_tai_khoan: String(row.so_tai_khoan || '').trim(),
                he_so: Math.max(0, Number(row.he_so) || 0),
                ngay_cong_chuan: parseNullableNumber(row.ngay_cong_chuan),
                ngay_huong: parseNullableNumber(row.ngay_huong),
                tien_dieu_chinh: asMoney(row.tien_dieu_chinh),
                so_tien: asMoney(row.so_tien),
                ghi_chu: String(row.ghi_chu || '').trim(),
            })), { transaction });
        }
        await sheet.update({
            ten_bang: req.body.ten_bang !== undefined ? String(req.body.ten_bang).trim() : sheet.ten_bang,
            ngay_lap: req.body.ngay_lap ? normalizeDate(req.body.ngay_lap) : sheet.ngay_lap,
            ghi_chu: req.body.ghi_chu !== undefined ? String(req.body.ghi_chu || '') : sheet.ghi_chu,
            tong_tien: calculated.reduce((sum, row) => sum + asMoney(row.so_tien), 0),
            updated_by_id: user.id,
            updated_by_name: user.name,
        }, { transaction });
    });
    await audit(req, 'CAP_NHAT_BANG_CHI_KINH_PHI', `Cập nhật bảng chi ID ${sheet.id}, ${calculated.length} người nhận`);
    return res.json({ ok: true, tong_tien: calculated.reduce((sum, row) => sum + asMoney(row.so_tien), 0) });
});

router.post('/bang-chi/:id/chot', financeOnly, async (req, res) => {
    const sheet = await KeToanKinhPhiBangChi.findByPk(req.params.id);
    if (!sheet) return res.status(404).json({ ok: false, error: 'Không tìm thấy bảng chi' });
    const user = currentUser(req);
    const lock = req.body.chot !== false;
    await sheet.update({
        trang_thai: lock ? 'da_chot' : 'nhap',
        ngay_chot: lock ? new Date() : null,
        nguoi_chot_id: lock ? user.id : null,
        nguoi_chot_ten: lock ? user.name : null,
        updated_by_id: user.id,
        updated_by_name: user.name,
    });
    await audit(req, lock ? 'CHOT_BANG_CHI_KINH_PHI' : 'MO_KHOA_BANG_CHI_KINH_PHI', `${lock ? 'Chốt' : 'Mở khóa'} bảng chi ID ${sheet.id}`);
    return res.json({ ok: true, data: sheet });
});

router.delete('/bang-chi/:id', financeOnly, async (req, res) => {
    const sheet = await KeToanKinhPhiBangChi.findByPk(req.params.id);
    if (!sheet) return res.status(404).json({ ok: false, error: 'Không tìm thấy bảng chi' });
    if (sheet.trang_thai === 'da_chot') return res.status(423).json({ ok: false, error: 'Bảng chi đã chốt' });
    const title = sheet.ten_bang;
    await sheet.destroy();
    await audit(req, 'XOA_BANG_CHI_KINH_PHI', `Xóa bảng chi "${title}"`);
    return res.json({ ok: true });
});

router.get('/nhat-ky', financeOnly, async (req, res) => {
    const rows = await KeToanLichSuThietLap.findAll({
        where: { hanh_dong: { [Op.iLike]: '%KINH_PHI%' } },
        order: [['created_at', 'DESC']],
        limit: Math.min(200, Number(req.query.limit) || 50),
    });
    return res.json({ ok: true, data: rows });
});

async function getSchoolInfoForRef(refDate = null) {
    const cauHinh = CauHinhHeThong
        ? await CauHinhHeThong.findOne({ raw: true }).catch(() => null)
        : null;
    return resolveSchoolInfoForDate(cauHinh, refDate);
}

function applySheetHeader(sheet, title, subtitle = '', schoolInfo = null) {
    const info = schoolInfo || resolveSchoolInfoForDate(null, null);
    sheet.mergeCells('A1:C1');
    sheet.getCell('A1').value = info.so_gd || 'SỞ GIÁO DỤC VÀ ĐÀO TẠO TP. HỒ CHÍ MINH';
    sheet.getCell('A1').font = { bold: true, size: 11 };
    sheet.getCell('A1').alignment = { horizontal: 'center', vertical: 'middle' };
    sheet.mergeCells('D1:H1');
    sheet.getCell('D1').value = 'CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM';
    sheet.getCell('D1').alignment = { horizontal: 'center', vertical: 'middle' };
    sheet.getCell('D1').font = { bold: true, size: 11 };
    sheet.getRow(1).height = 20;
    sheet.mergeCells('A2:C2');
    sheet.getCell('A2').value = info.ten_truong_upper || 'TRƯỜNG THCS VÀ THPT LÊ THỊ HỒNG GẤM';
    sheet.getCell('A2').font = { bold: true, size: 11 };
    sheet.getCell('A2').alignment = { horizontal: 'center', vertical: 'middle' };
    sheet.mergeCells('D2:H2');
    sheet.getCell('D2').value = 'Độc lập - Tự do - Hạnh phúc';
    sheet.getCell('D2').alignment = { horizontal: 'center', vertical: 'middle' };
    sheet.getRow(2).height = 20;
    sheet.mergeCells('A4:H4');
    sheet.getCell('A4').value = title;
    sheet.getCell('A4').font = { bold: true, size: 14 };
    sheet.getCell('A4').alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    sheet.getRow(4).height = 32;
    if (subtitle) {
        sheet.mergeCells('A5:H5');
        sheet.getCell('A5').value = subtitle;
        sheet.getCell('A5').alignment = { horizontal: 'center' };
        sheet.getCell('A5').font = { italic: true };
    }
}

function styleTable(sheet, fromRow, toRow, columns) {
    for (let row = fromRow; row <= toRow; row += 1) {
        for (let col = 1; col <= columns; col += 1) {
            const cell = sheet.getCell(row, col);
            cell.border = {
                top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' },
            };
            cell.alignment = { vertical: 'middle', wrapText: true };
        }
    }
    const header = sheet.getRow(fromRow);
    header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E4E79' } };
    header.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
}

function dateVn(value) {
    const date = normalizeDate(value);
    return date ? date.split('-').reverse().join('/') : '';
}

function vnMoneyNumFmt(val = 0) {
    const n = Math.round(Number(val) || 0);
    if (n < 0) {
        const abs = Math.abs(n);
        if (abs >= 1e9) return '0"."000"."000"."000;-0"."000"."000"."000;0';
        if (abs >= 1e6) return '0"."000"."000;-0"."000"."000;0';
        if (abs >= 1e3) return '0"."000;-0"."000;0';
        return '0;-0;0';
    }
    if (n >= 1e9) return '0"."000"."000"."000';
    return '[>=1000000]0"."000"."000;[>=1000]0"."000;0';
}

async function sendWorkbook(res, workbook, filename) {
    workbook.eachSheet((ws) => {
        ws.eachRow({ includeEmpty: false }, (row) => {
            row.eachCell({ includeEmpty: false }, (cell) => {
                cell.font = { ...(cell.font || {}), name: 'Times New Roman' };
                if (cell.numFmt === '#,##0') {
                    const rawVal = cell.value && typeof cell.value === 'object' ? cell.value.result : cell.value;
                    cell.numFmt = vnMoneyNumFmt(rawVal);
                } else if (cell.numFmt === '#,##0" đ"') {
                    const rawVal = cell.value && typeof cell.value === 'object' ? cell.value.result : cell.value;
                    cell.numFmt = `${vnMoneyNumFmt(rawVal)}" đ"`;
                }
            });
        });
    });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    const safeAscii = filename
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/đ/g, 'd')
        .replace(/Đ/g, 'D')
        .replace(/[^a-zA-Z0-9_.\- ]/g, '_');
    res.setHeader(
        'Content-Disposition',
        `attachment; filename="${safeAscii}"; filename*=UTF-8''${encodeURIComponent(filename)}`
    );
    await workbook.xlsx.write(res);
    res.end();
}

router.get('/mau-import', financeOnly, async (req, res) => {
    const activity = ACTIVITY_CONFIG[req.query.loai_hoat_dong] ? req.query.loai_hoat_dong : 'bong_ban';
    const cfg = ACTIVITY_CONFIG[activity];
    const schoolInfo = await getSchoolInfoForRef(null);
    const workbook = new ExcelJS.Workbook();
    workbook.creator = schoolInfo.ten_truong;
    const sheet = workbook.addWorksheet('MAU_NHAP_THU', {
        pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true },
    });
    applySheetHeader(
        sheet,
        `FILE MẪU NHẬP KHOẢN THU ${cfg.shortLabel.toUpperCase()}`,
        'Điền danh sách học sinh bên dưới rồi dùng chức năng Nhập từ Excel trên hệ thống',
        schoolInfo
    );
    sheet.getRow(7).values = [
        'STT',
        'Ngày thu',
        'Mã học sinh',
        'Họ và tên',
        'Lớp',
        'Số chứng từ',
        'Số tiền',
        'Hình thức thu',
    ];
    sheet.getRow(8).values = [
        1,
        '05/10/2026',
        '26001',
        'Nguyễn Văn Minh',
        '10A1',
        'PT001',
        cfg.don_gia,
        'Chuyển khoản',
    ];
    sheet.getRow(9).values = [
        2,
        '05/10/2026',
        '26002',
        'Trần Ngọc Anh',
        '10A2',
        'PT002',
        cfg.don_gia,
        'Chuyển khoản',
    ];
    sheet.getCell(8, 7).numFmt = '#,##0';
    sheet.getCell(9, 7).numFmt = '#,##0';
    styleTable(sheet, 7, 9, 8);
    [7, 14, 18, 30, 12, 16, 16, 22].forEach((width, i) => {
        sheet.getColumn(i + 1).width = width;
    });
    return sendWorkbook(res, workbook, `mau_nhap_khoan_thu_${activity}.xlsx`);
});

router.get('/ky/:id/xuat-tong-hop', financeOnly, async (req, res) => {
    const period = await loadPeriodWithData(req.params.id);
    if (!period) return res.status(404).json({ ok: false, error: 'Không tìm thấy đợt thu' });
    const data = period.toJSON();
    const schoolInfo = await getSchoolInfoForRef(data);
    const rows = (data.khoan_thu || []).sort((a, b) => String(a.ngay_thu).localeCompare(String(b.ngay_thu)));
    const summary = calculatePeriodSummary(data, rows, (data.bang_chi || []).reduce((sum, row) => sum + asMoney(row.tong_tien), 0));
    const workbook = new ExcelJS.Workbook();
    workbook.creator = schoolInfo.ten_truong;
    const sheet = workbook.addWorksheet('DANH SÁCH THU', { pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true } });
    applySheetHeader(sheet, 'DANH SÁCH HỌC SINH ĐÃ NỘP TIỀN', `${ACTIVITY_CONFIG[data.loai_hoat_dong].label} - ${data.ten_dot} - Năm học ${data.nam_hoc}`, schoolInfo);
    sheet.getRow(7).values = ['STT', 'Ngày thu', 'Mã học sinh', 'Họ và tên', 'Lớp', 'Số chứng từ', 'Số tiền', 'Hình thức thu'];
    rows.forEach((row, index) => {
        sheet.getRow(8 + index).values = [index + 1, dateVn(row.ngay_thu), row.ma_hoc_sinh, row.ho_ten, row.lop, row.so_chung_tu, asMoney(row.so_tien), row.hinh_thuc_thu];
        sheet.getCell(8 + index, 7).numFmt = '#,##0" đ"';
    });
    const totalRow = 8 + rows.length;
    sheet.mergeCells(totalRow, 1, totalRow, 6);
    sheet.getCell(totalRow, 1).value = 'TỔNG CỘNG';
    sheet.getCell(totalRow, 1).font = { bold: true };
    sheet.getCell(totalRow, 7).value = rows.length
        ? { formula: `SUM(G8:G${totalRow - 1})`, result: summary.doanh_thu }
        : 0;
    sheet.getCell(totalRow, 7).numFmt = '#,##0" đ"';
    sheet.getCell(totalRow, 7).font = { bold: true };
    styleTable(sheet, 7, totalRow, 8);
    [7, 14, 20, 32, 12, 18, 16, 28].forEach((width, i) => { sheet.getColumn(i + 1).width = width; });
    sheet.addRow([]);
    sheet.addRow(['Người lập', '', '', '', '', '', schoolInfo.chuc_vu_ky]);
    sheet.addRow(['', '', '', '', '', '', '']);
    sheet.addRow(['Trần Thị Hồng Cẩm', '', '', '', '', '', schoolInfo.nguoi_ky]);

    const report = workbook.addWorksheet('TỔNG HỢP');
    applySheetHeader(report, `TỔNG HỢP KINH PHÍ ${ACTIVITY_CONFIG[data.loai_hoat_dong].shortLabel.toUpperCase()}`, `${data.ten_dot} - Năm học ${data.nam_hoc}`, schoolInfo);
    report.getRow(7).values = ['Nội dung', 'Số tiền', 'Tỷ lệ/Ghi chú'];
    const summaryRows = [
        ['Tổng doanh thu', summary.doanh_thu, `${summary.so_hoc_sinh} học sinh / ${summary.so_giao_dich} giao dịch`],
        [`Trích ${data.ty_le_trich}%`, summary.trich_giu_lai, 'Phần quản lý'],
        [`Hóa đơn ${data.ty_le_hoa_don}%`, summary.hoa_don, 'Theo bảng tổng hợp chính'],
        [`Thuế TNDN ${data.ty_le_thue_tndn}%`, summary.thue_tndn, 'Tính trên doanh thu'],
        [`CSVC ${data.ty_le_csvc}%`, summary.co_so_vat_chat, 'Tính trên phần trích sau thuế'],
        ['Tổ trưởng bộ môn', summary.tien_to_truong, 'Theo đợt'],
        ['GVCN quản lý học sinh', summary.tien_gvcn, '28 lớp × 150.000đ trong biểu mẫu nguồn'],
        ['Quỹ Ban quản lý', summary.quy_bql, 'Trích - Thuế - CSVC - Tổ trưởng - GVCN'],
        ['Đã lập bảng chi', summary.da_lap_bang_chi, 'Theo các bảng chi trong hệ thống'],
        ['Còn lại chưa chi từ phần trích', summary.con_lai_chua_chi, 'Sau thuế, CSVC và bảng chi thực tế'],
    ];
    summaryRows.forEach((row) => report.addRow(row));
    for (let r = 8; r < 8 + summaryRows.length; r += 1) report.getCell(r, 2).numFmt = '#,##0" đ"';
    styleTable(report, 7, 7 + summaryRows.length, 3);
    report.getColumn(1).width = 38;
    report.getColumn(2).width = 20;
    report.getColumn(3).width = 52;
    return sendWorkbook(res, workbook, `tong_hop_${data.loai_hoat_dong}_${data.id}.xlsx`);
});

function formatTitleTwoLinesForPayout(rawTitle = '') {
    const clean = String(rawTitle || '').trim();
    const idx = clean.toUpperCase().lastIndexOf(' THÁNG ');
    if (idx > 12) {
        return `${clean.slice(0, idx).trim()}\n${clean.slice(idx + 1).trim()}`;
    }
    return clean;
}

router.get('/bang-chi/:id/xuat', financeOnly, async (req, res) => {
    const sheetModel = await KeToanKinhPhiBangChi.findByPk(req.params.id, {
        include: [
            { model: KeToanKinhPhiKy, as: 'ky' },
            { model: KeToanKinhPhiNguoiNhan, as: 'nguoi_nhan' },
        ],
    });
    if (!sheetModel) return res.status(404).json({ ok: false, error: 'Không tìm thấy bảng chi' });
    const data = sheetModel.toJSON();
    const schoolInfo = await getSchoolInfoForRef(data.ngay_lap || data.ky);
    let members = (data.nguoi_nhan || []).sort((a, b) => a.stt - b.stt);
    const { pool: rawBqlPool, periods: sheetPeriods } = await computeSheetBqlPool(data);
    if (data.trang_thai !== 'da_chot' && data.loai_bang === 'bql' && sheetPeriods.length) {
        const unified = await buildUnifiedPayoutRows(sheetPeriods, members);
        members = unified.rows;
    }
    const bqlPoolRounded = Math.round(asMoney(rawBqlPool));
    const totalStudents = (sheetPeriods || []).reduce(
        (sum, p) => sum + Number(calculatePeriodSummary(p, p.khoan_thu || [], 0).so_hoc_sinh || 0),
        0
    );
    const totalAmount = members.reduce((sum, r) => sum + Math.round(asMoney(r.so_tien)), 0);
    const totalHeSo = members.reduce(
        (sum, r) => sum + ((Number(r.he_so) || 0) > 0 ? Number(r.he_so) : 0),
        0
    );
    const actualBqlSum = members.reduce(
        (sum, r) => sum + ((Number(r.he_so) || 0) > 0 ? Math.round(asMoney(r.so_tien)) : 0),
        0
    );
    const nhapCsvc =
        data.loai_bang === 'bql' && bqlPoolRounded > 0
            ? Math.max(0, bqlPoolRounded - actualBqlSum)
            : 0;
    const useBqlFormula = data.loai_bang === 'bql' && bqlPoolRounded > 0 && totalHeSo > 0;
    const unitRateForFormula = useBqlFormula ? bqlPoolRounded / totalHeSo : 0;

    const parsedDate = normalizeDate(data.ngay_lap) || new Date().toISOString().slice(0, 10);
    const [yyyy, mm, dd] = parsedDate.split('-');
    const dateHeaderLine = `TP. Hồ Chí Minh, ngày ${dd} tháng ${mm} năm ${yyyy}`;

    const accountantRow = members.find((m) =>
        String(m.nhiem_vu || '').toLowerCase().includes('kế toán')
    );
    const reqUser = currentUser(req);
    const accountantName =
        accountantRow?.ho_ten ||
        (reqUser.role === 'Kế toán' && reqUser.name ? reqUser.name : 'Trần Thị Hồng Cẩm');

    const periodMonthYear = resolvePeriodCalendarMonthYear(data.ky).replace('/', '-');
    const actShort =
        data.ky?.loai_hoat_dong === 'tieng_anh'
            ? 'TIẾNG ANH'
            : data.ky?.loai_hoat_dong === 'ai'
            ? 'AI'
            : 'BÓNG BÀN';
    const sheetTabName = `${actShort} ${periodMonthYear}`.slice(0, 31);

    const workbook = new ExcelJS.Workbook();
    workbook.creator = schoolInfo.ten_truong;
    const sheet = workbook.addWorksheet(sheetTabName, {
        pageSetup: {
            paperSize: 9,
            orientation: 'portrait',
            fitToPage: true,
            fitToWidth: 1,
            fitToHeight: members.length <= 42 ? 1 : 0,
            margins: { left: 0.45, right: 0.3, top: 0.55, bottom: 0.55, header: 0.25, footer: 0.25 },
        },
    });

    // Header quốc hiệu & tên trường chuẩn biểu mẫu BQL / GVCN (7 cột A..G: gộp A:C và D:G)
    sheet.mergeCells('A1:C1');
    sheet.getCell('A1').value = schoolInfo.so_gd || 'SỞ GIÁO DỤC VÀ ĐÀO TẠO TP. HỒ CHÍ MINH';
    sheet.getCell('A1').font = { size: 11 };
    sheet.getCell('A1').alignment = { horizontal: 'center', vertical: 'middle' };

    sheet.mergeCells('D1:G1');
    sheet.getCell('D1').value = 'CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM';
    sheet.getCell('D1').font = { bold: true, size: 11 };
    sheet.getCell('D1').alignment = { horizontal: 'center', vertical: 'middle' };
    sheet.getRow(1).height = 20;

    sheet.mergeCells('A2:C2');
    sheet.getCell('A2').value = schoolInfo.ten_truong_upper || 'TRƯỜNG THCS VÀ THPT LÊ THỊ HỒNG GẤM';
    sheet.getCell('A2').font = { bold: true, size: 11 };
    sheet.getCell('A2').alignment = { horizontal: 'center', vertical: 'middle' };

    sheet.mergeCells('D2:G2');
    sheet.getCell('D2').value = 'Độc lập - Tự do - Hạnh phúc';
    sheet.getCell('D2').font = { bold: true, underline: true, size: 11 };
    sheet.getCell('D2').alignment = { horizontal: 'center', vertical: 'middle' };
    sheet.getRow(2).height = 20;

    sheet.mergeCells('A3:C3');
    sheet.getCell('A3').value = '****';
    sheet.getCell('A3').font = { size: 11 };
    sheet.getCell('A3').alignment = { horizontal: 'center', vertical: 'middle' };

    sheet.mergeCells('D3:G3');
    sheet.getCell('D3').value = dateHeaderLine;
    sheet.getCell('D3').font = { italic: true, size: 11 };
    sheet.getCell('D3').alignment = { horizontal: 'center', vertical: 'middle' };
    sheet.getRow(3).height = 20;

    const formattedTitle = formatTitleTwoLinesForPayout(data.ten_bang);
    sheet.mergeCells('A5:G5');
    sheet.getCell('A5').value = formattedTitle;
    sheet.getCell('A5').font = { bold: true, size: 14 };
    sheet.getCell('A5').alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    sheet.getRow(5).height = formattedTitle.includes('\n') ? 42 : 28;

    const headerRowIdx = 7;
    sheet.getRow(headerRowIdx).values = ['STT', 'HỌ VÀ TÊN', 'NHIỆM VỤ', 'HỆ SỐ', 'SỐ TIỀN', 'TÀI KHOẢN', 'GHI CHÚ'];
    sheet.getRow(headerRowIdx).height = 25;
    for (let c = 1; c <= 7; c += 1) {
        const hCell = sheet.getCell(headerRowIdx, c);
        hCell.font = { bold: true, size: 12, color: { argb: 'FF000000' } };
        hCell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        hCell.border = {
            top: { style: 'thin' },
            left: { style: 'thin' },
            bottom: { style: 'thin' },
            right: { style: 'thin' },
        };
    }

    const startDataRow = 8;
    members.forEach((row, index) => {
        const rIdx = startDataRow + index;
        const hsNum = Number(row.he_so) || 0;
        const isGvcn =
            hsNum === 0 &&
            (String(row.nhiem_vu || '').toUpperCase().includes('GVCN') ||
                /^\d{1,2}[A-Za-z]+\d*$/.test(String(row.ma_nhan_su || '').trim()));
        const heSoDisplay = hsNum > 0 ? hsNum : '';
        const gvcnClass = String(row.ma_nhan_su || '').trim();
        const rawNote = String(row.ghi_chu || '').trim();
        const ghiChuDisplay = isGvcn
            ? (gvcnClass && rawNote && !rawNote.includes(gvcnClass) ? `${gvcnClass} - ${rawNote}` : (gvcnClass || rawNote))
            : rawNote;
        const actualVal = Math.round(asMoney(row.so_tien));

        let moneyCellValue = actualVal;
        if (useBqlFormula && hsNum > 0) {
            const stdDays = Number(row.ngay_cong_chuan);
            const benDays =
                row.ngay_huong === '' || row.ngay_huong === null || row.ngay_huong === undefined
                    ? NaN
                    : Number(row.ngay_huong);
            const adj = Math.round(asMoney(row.tien_dieu_chinh));
            let baseFormula;
            let expectedBase;
            if (stdDays > 0 && Number.isFinite(benDays)) {
                baseFormula = `ROUND(D${rIdx}*$J$8/${stdDays}*${benDays},0)`;
                expectedBase = Math.round(hsNum * unitRateForFormula * (benDays / stdDays));
            } else {
                baseFormula = `ROUND(D${rIdx}*$J$8,0)`;
                expectedBase = Math.round(hsNum * unitRateForFormula);
            }
            let formulaStr =
                adj > 0
                    ? `${baseFormula}+${adj}`
                    : adj < 0
                        ? `${baseFormula}-${Math.abs(adj)}`
                        : baseFormula;
            const expectedVal = expectedBase + adj;
            const roundDiff = actualVal - expectedVal;
            if (roundDiff !== 0 && Math.abs(roundDiff) <= 50) {
                formulaStr =
                    roundDiff > 0 ? `${formulaStr}+${roundDiff}` : `${formulaStr}-${Math.abs(roundDiff)}`;
            }
            moneyCellValue = { formula: formulaStr, result: actualVal };
        }

        sheet.getRow(rIdx).height = 20;
        sheet.getRow(rIdx).values = [
            index + 1,
            String(row.ho_ten || '').trim(),
            String(row.nhiem_vu || '').trim(),
            heSoDisplay,
            moneyCellValue,
            String(row.so_tai_khoan || '').trim(),
            ghiChuDisplay,
        ];

        for (let c = 1; c <= 7; c += 1) {
            const cell = sheet.getCell(rIdx, c);
            cell.font = { size: 12 };
            cell.border = {
                top: { style: 'thin' },
                left: { style: 'thin' },
                bottom: { style: 'thin' },
                right: { style: 'thin' },
            };
            if (c === 2) cell.alignment = { horizontal: 'left', vertical: 'middle' };
            else if (c === 5) cell.alignment = { horizontal: 'right', vertical: 'middle' };
            else cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: c === 3 || c === 7 };
        }

        if (hsNum > 0) {
            sheet.getCell(rIdx, 4).numFmt = '#,##0.0';
        } else {
            sheet.getCell(rIdx, 4).numFmt = '@';
        }
        sheet.getCell(rIdx, 5).numFmt = '#,##0';
        sheet.getCell(rIdx, 6).numFmt = '@';
        sheet.getCell(rIdx, 7).numFmt = '@';
    });

    const totalRow = startDataRow + members.length;
    sheet.getRow(totalRow).height = 22;
    sheet.getCell(totalRow, 1).value = '';
    sheet.getCell(totalRow, 2).value = 'Cộng';
    sheet.getCell(totalRow, 3).value = '';
    sheet.getCell(totalRow, 4).value =
        members.length && totalHeSo > 0
            ? { formula: `SUM(D${startDataRow}:D${totalRow - 1})`, result: totalHeSo }
            : '';
    sheet.getCell(totalRow, 5).value = members.length
        ? { formula: `SUM(E${startDataRow}:E${totalRow - 1})`, result: totalAmount }
        : 0;
    sheet.getCell(totalRow, 6).value = '';
    sheet.getCell(totalRow, 7).value = '';

    for (let c = 1; c <= 7; c += 1) {
        const tCell = sheet.getCell(totalRow, c);
        tCell.font = { bold: true, size: 12, color: { argb: 'FF000000' } };
        tCell.border = {
            top: { style: 'thin' },
            left: { style: 'thin' },
            bottom: { style: 'double' },
            right: { style: 'thin' },
        };
        if (c === 5) {
            tCell.alignment = { horizontal: 'right', vertical: 'middle' };
            tCell.numFmt = '#,##0';
        } else {
            tCell.alignment = { horizontal: 'center', vertical: 'middle' };
            if (c === 4 && totalHeSo > 0) tCell.numFmt = '#,##0.00';
        }
    }

    // Bảng tham số công thức đặt bên phải (cột I:J, nằm ngoài vùng in A1:G{nameRow})
    if (useBqlFormula) {
        sheet.mergeCells('I6:J6');
        sheet.getCell('I6').value = 'THAM SỐ CÔNG THỨC (KHÔNG IN)';
        sheet.getCell('I6').font = { bold: true, size: 10, color: { argb: 'FF0F172A' } };
        sheet.getCell('I6').fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: 'FFE2E8F0' },
        };
        sheet.getCell('I6').alignment = { horizontal: 'center', vertical: 'middle' };

        const refRows = [
            { row: 7, label: 'Quỹ BQL', val: bqlPoolRounded, fmt: '#,##0', boldVal: true },
            {
                row: 8,
                label: 'Đơn giá 1 hệ số',
                val: { formula: `IF(D${totalRow}>0,J7/D${totalRow},0)`, result: unitRateForFormula },
                fmt: '#,##0',
                boldVal: true,
            },
            { row: 9, label: 'Tổng SLHS', val: totalStudents, fmt: '#,##0', boldVal: false },
        ];
        if (nhapCsvc > 50) {
            refRows.push({
                row: 10,
                label: 'Nhập CSVC (nghỉ phép)',
                val: {
                    formula: `J7-SUMIF(D${startDataRow}:D${totalRow - 1},">0",E${startDataRow}:E${totalRow - 1})`,
                    result: nhapCsvc,
                },
                fmt: '#,##0',
                boldVal: true,
            });
        }
        refRows.forEach((item) => {
            const lblCell = sheet.getCell(item.row, 9);
            const valCell = sheet.getCell(item.row, 10);
            lblCell.value = item.label;
            lblCell.font = { size: 11, color: { argb: 'FF334155' } };
            lblCell.alignment = { horizontal: 'left', vertical: 'middle' };
            valCell.value = item.val;
            valCell.font = { bold: item.boldVal, size: 11, color: { argb: 'FF0F172A' } };
            valCell.alignment = { horizontal: 'right', vertical: 'middle' };
            valCell.numFmt = item.fmt;
            [lblCell, valCell].forEach((c) => {
                c.border = {
                    top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
                    left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
                    bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
                    right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
                };
            });
        });
    }

    [6, 26, 26, 10, 16, 18, 12, 3, 24, 16].forEach((width, i) => {
        sheet.getColumn(i + 1).width = width;
    });

    const wordsRow = totalRow + 1;
    sheet.getRow(wordsRow).height = 24;
    sheet.mergeCells(wordsRow, 1, wordsRow, 2);
    sheet.getCell(wordsRow, 1).value = 'Số tiền bằng chữ:';
    sheet.getCell(wordsRow, 1).font = { bold: true, italic: true, size: 12 };
    sheet.getCell(wordsRow, 1).alignment = { horizontal: 'right', vertical: 'middle' };

    sheet.mergeCells(wordsRow, 3, wordsRow, 7);
    sheet.getCell(wordsRow, 3).value = numberToVietnameseWords(totalAmount);
    sheet.getCell(wordsRow, 3).font = { bold: true, italic: true, size: 12 };
    sheet.getCell(wordsRow, 3).alignment = { horizontal: 'left', vertical: 'middle', wrapText: true };

    const signRow = wordsRow + 2;
    sheet.mergeCells(signRow, 1, signRow, 3);
    sheet.getCell(signRow, 1).value = 'Phụ trách kế toán';
    sheet.getCell(signRow, 1).font = { bold: true, size: 12 };
    sheet.getCell(signRow, 1).alignment = { horizontal: 'center', vertical: 'middle' };

    sheet.mergeCells(signRow, 5, signRow, 7);
    sheet.getCell(signRow, 5).value = schoolInfo.chuc_vu_ky || 'Phó Hiệu Trưởng';
    sheet.getCell(signRow, 5).font = { bold: true, size: 12 };
    sheet.getCell(signRow, 5).alignment = { horizontal: 'center', vertical: 'middle' };

    const nameRow = signRow + 4;
    sheet.mergeCells(nameRow, 1, nameRow, 3);
    sheet.getCell(nameRow, 1).value = accountantName;
    sheet.getCell(nameRow, 1).font = { bold: true, size: 12 };
    sheet.getCell(nameRow, 1).alignment = { horizontal: 'center', vertical: 'middle' };

    sheet.mergeCells(nameRow, 5, nameRow, 7);
    sheet.getCell(nameRow, 5).value = schoolInfo.nguoi_ky || '';
    sheet.getCell(nameRow, 5).font = { bold: true, size: 12 };
    sheet.getCell(nameRow, 5).alignment = { horizontal: 'center', vertical: 'middle' };

    sheet.pageSetup.printArea = `A1:G${nameRow}`;

    const actFileLabel =
        data.ky?.loai_hoat_dong === 'tieng_anh'
            ? 'TIẾNG ANH'
            : data.ky?.loai_hoat_dong === 'ai'
            ? 'AI'
            : 'CLB BÓNG BÀN';
    const titleMonthMatch = String(data.ten_bang || '').match(/THÁNG\s*0?(\d{1,2})/i);
    const fileMonth = titleMonthMatch ? Number(titleMonthMatch[1]) : Number(data.ky?.thang) || '';
    const fileNamHoc = data.ky?.nam_hoc || '';
    const exportFileName = `BQL - ${actFileLabel} ${fileNamHoc}${fileMonth ? ` THANG ${fileMonth}` : ''}`
        .replace(/\s+/g, ' ')
        .trim();

    return sendWorkbook(res, workbook, `${exportFileName}.xlsx`);
});

router.get('/tong-hop-9-thang/xuat', financeOnly, async (req, res) => {
    await ensureThietLapTable();
    const systemNamHoc = await getSystemNamHoc();
    const namHoc = req.query.nam_hoc ? String(req.query.nam_hoc).trim() : systemNamHoc;
    const reqAct = req.query.loai_hoat_dong ? String(req.query.loai_hoat_dong).trim() : '';
    const activitiesToExport =
        reqAct && ACTIVITY_CONFIG[reqAct] ? [reqAct] : ['bong_ban', 'tieng_anh', 'ai'];

    const [schoolInfo, settingsMap, allPeriods, allSheets] = await Promise.all([
        getSchoolInfoForRef(null),
        getActivitySettingsMap(namHoc),
        KeToanKinhPhiKy.findAll({
            where: { nam_hoc: namHoc, loai_hoat_dong: { [Op.in]: activitiesToExport } },
            include: [
                { model: KeToanKinhPhiKhoanThu, as: 'khoan_thu', required: false },
                { model: KeToanKinhPhiBangChi, as: 'bang_chi', required: false },
            ],
        }),
        KeToanKinhPhiBangChi.findAll({
            include: [
                {
                    model: KeToanKinhPhiKy,
                    as: 'ky',
                    where: { nam_hoc: namHoc },
                    required: true,
                    attributes: ['id', 'nam_hoc', 'loai_hoat_dong'],
                },
            ],
        }),
    ]);

    const settledPeriodIds = new Set();
    allSheets.forEach((sh) => {
        const sj = sh.toJSON();
        if (sj.ky_id) settledPeriodIds.add(Number(sj.ky_id));
        if (Array.isArray(sj.danh_sach_ky_id)) {
            sj.danh_sach_ky_id.forEach((pid) => {
                if (Number(pid) > 0) settledPeriodIds.add(Number(pid));
            });
        }
    });

    const serializedPeriods = allPeriods.map(serializePeriod);
    const SCHOOL_MONTHS_LIST = [9, 10, 11, 12, 1, 2, 3, 4, 5];
    const reqUser = currentUser(req);
    const nguoiLap = reqUser.name || 'Trần Thị Hồng Cẩm';
    const today = new Date();
    const dd = String(today.getDate()).padStart(2, '0');
    const mm = String(today.getMonth() + 1).padStart(2, '0');
    const yyyy = today.getFullYear();

    const workbook = new ExcelJS.Workbook();
    workbook.creator = schoolInfo.ten_truong;

    activitiesToExport.forEach((act) => {
        const cfg = settingsMap[act] || ACTIVITY_CONFIG[act];
        const actLabelUpper =
            act === 'bong_ban'
                ? 'CÂU LẠC BỘ BÓNG BÀN'
                : act === 'ai'
                ? 'CHƯƠNG TRÌNH TRÍ TUỆ NHÂN TẠO (AI)'
                : 'TIẾNG ANH NGƯỜI NƯỚC NGOÀI';
        const tabName = act === 'bong_ban' ? 'BÓNG BÀN' : act === 'ai' ? 'AI' : 'TIẾNG ANH';

        const byMonth = {};
        SCHOOL_MONTHS_LIST.forEach((m) => {
            byMonth[m] = {
                settled: false,
                doanh_thu: 0,
                trich_giu_lai: 0,
                hoa_don: 0,
                thue_tndn: 0,
                co_so_vat_chat: 0,
                tien_to_truong: 0,
                tien_gvcn: 0,
                quy_bql: 0,
            };
        });

        let settledMonthsCount = 0;
        SCHOOL_MONTHS_LIST.forEach((m) => {
            const paidList = serializedPeriods.filter(
                (p) =>
                    p.loai_hoat_dong === act &&
                    Number(p.thang) === m &&
                    settledPeriodIds.has(Number(p.id))
            );
            if (!paidList.length) return;
            byMonth[m].settled = true;
            settledMonthsCount += 1;
            paidList.forEach((p) => {
                const th = p.tong_hop || {};
                byMonth[m].doanh_thu += Math.round(Number(th.doanh_thu) || 0);
                byMonth[m].trich_giu_lai += Math.round(Number(th.trich_giu_lai) || 0);
                byMonth[m].hoa_don += Math.round(Number(th.hoa_don) || 0);
                byMonth[m].thue_tndn += Math.round(Number(th.thue_tndn) || 0);
                byMonth[m].co_so_vat_chat += Math.round(Number(th.co_so_vat_chat) || 0);
                byMonth[m].tien_to_truong += Math.round(Number(th.tien_to_truong) || 0);
                byMonth[m].tien_gvcn += Math.round(Number(th.tien_gvcn) || 0);
                byMonth[m].quy_bql += Math.round(Number(th.quy_bql) || 0);
            });
        });

        const trichPct = Number(cfg.ty_le_trich ?? (act === 'tieng_anh' ? 15 : 17));
        const hoaDonPct = Number(cfg.ty_le_hoa_don ?? Math.round((100 - trichPct) * 100) / 100);
        const thuePct = Number(cfg.ty_le_thue_tndn ?? 2);
        const csvcPct = Number(cfg.ty_le_csvc ?? 5);
        const soLopGvcn = Number(cfg.so_lop_gvcn ?? 29);

        const sheet = workbook.addWorksheet(tabName, {
            pageSetup: {
                paperSize: 9,
                orientation: 'landscape',
                fitToPage: true,
                fitToWidth: 1,
                fitToHeight: 1,
                margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 },
            },
        });

        sheet.mergeCells('A1:E1');
        sheet.getCell('A1').value = schoolInfo.so_gd || 'SỞ GIÁO DỤC VÀ ĐÀO TẠO TP. HỒ CHÍ MINH';
        sheet.getCell('A1').font = { size: 11 };
        sheet.getCell('A1').alignment = { horizontal: 'center', vertical: 'middle' };

        sheet.mergeCells('F1:K1');
        sheet.getCell('F1').value = 'CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM';
        sheet.getCell('F1').font = { bold: true, size: 11 };
        sheet.getCell('F1').alignment = { horizontal: 'center', vertical: 'middle' };

        sheet.mergeCells('A2:E2');
        sheet.getCell('A2').value = schoolInfo.ten_truong_upper || 'TRƯỜNG THCS VÀ THPT LÊ THỊ HỒNG GẤM';
        sheet.getCell('A2').font = { bold: true, size: 11 };
        sheet.getCell('A2').alignment = { horizontal: 'center', vertical: 'middle' };

        sheet.mergeCells('F2:K2');
        sheet.getCell('F2').value = 'Độc lập - Tự do - Hạnh phúc';
        sheet.getCell('F2').font = { bold: true, underline: true, size: 11 };
        sheet.getCell('F2').alignment = { horizontal: 'center', vertical: 'middle' };

        sheet.mergeCells('A4:K4');
        sheet.getCell('A4').value = `BẢNG TỔNG HỢP KINH PHÍ ${actLabelUpper} — NĂM HỌC ${namHoc}`;
        sheet.getCell('A4').font = { bold: true, size: 13 };
        sheet.getCell('A4').alignment = { horizontal: 'center', vertical: 'middle' };
        sheet.getRow(4).height = 26;

        const headerRowIdx = 6;
        sheet.getRow(headerRowIdx).values = ['', ...SCHOOL_MONTHS_LIST, 'TC'];
        sheet.getRow(headerRowIdx).height = 24;
        for (let c = 1; c <= 11; c += 1) {
            const cell = sheet.getCell(headerRowIdx, c);
            cell.font = { bold: true, size: 11, color: { argb: c === 11 ? 'FF065F46' : 'FF000000' } };
            cell.fill = {
                type: 'pattern',
                pattern: 'solid',
                fgColor: { argb: c === 11 ? 'FFD1FAE5' : 'FFF1F5F9' },
            };
            cell.alignment = { horizontal: 'center', vertical: 'middle' };
            cell.border = {
                top: { style: 'thin' },
                left: { style: 'thin' },
                bottom: { style: 'thin' },
                right: { style: 'thin' },
            };
        }

        const rowDefs = [
            { label: 'Doanh thu', key: 'doanh_thu' },
            { label: `Trích ${trichPct}%`, key: 'trich_giu_lai' },
            { label: `Xuất hóa đơn ${hoaDonPct}%`, key: 'hoa_don' },
            { label: `Nộp thuế TNDN ${thuePct}%`, key: 'thue_tndn' },
            { label: `CSVC ${csvcPct}%`, key: 'co_so_vat_chat' },
            { label: 'TỔ TRƯỞNG', key: 'tien_to_truong' },
            { label: `GVCN ${soLopGvcn}`, key: 'tien_gvcn' },
            { label: 'TỔNG', key: 'tong', isSummary: true, formulaType: 'tong' },
            { label: 'SỐ TÍNH BQL', key: 'quy_bql', isSummary: true, isBottomDouble: true, formulaType: 'bql' },
        ];

        rowDefs.forEach((def, idx) => {
            const rIdx = 7 + idx;
            sheet.getRow(rIdx).height = 22;
            const lblCell = sheet.getCell(rIdx, 1);
            lblCell.value = def.label;
            lblCell.font = {
                bold: Boolean(def.isSummary),
                size: 11,
                color: { argb: def.isSummary ? 'FFB91C1C' : 'FF000000' },
            };
            lblCell.alignment = { horizontal: 'left', vertical: 'middle' };

            let rowSum = 0;
            SCHOOL_MONTHS_LIST.forEach((m, mIdx) => {
                const colIdx = 2 + mIdx;
                const colLetter = sheet.getColumn(colIdx).letter;
                const mData = byMonth[m];
                const cell = sheet.getCell(rIdx, colIdx);
                if (mData.settled) {
                    if (def.formulaType === 'tong') {
                        const val = mData.doanh_thu - mData.hoa_don - mData.thue_tndn - mData.co_so_vat_chat;
                        rowSum += val;
                        cell.value = { formula: `${colLetter}7-${colLetter}9-${colLetter}10-${colLetter}11`, result: val };
                    } else if (def.formulaType === 'bql') {
                        const val = mData.quy_bql;
                        rowSum += val;
                        cell.value = { formula: `${colLetter}14-${colLetter}12-${colLetter}13`, result: val };
                    } else {
                        const val = mData[def.key] || 0;
                        rowSum += val;
                        cell.value = val !== 0 ? val : '';
                    }
                } else {
                    cell.value = '';
                }
                cell.numFmt = '#,##0';
                cell.alignment = { horizontal: 'right', vertical: 'middle' };
                cell.font = {
                    bold: Boolean(def.isSummary),
                    size: 11,
                    color: { argb: def.isSummary ? 'FFB91C1C' : 'FF000000' },
                };
            });

            const tcCell = sheet.getCell(rIdx, 11);
            tcCell.value =
                settledMonthsCount > 0 ? { formula: `SUM(B${rIdx}:J${rIdx})`, result: rowSum } : '';
            tcCell.numFmt = '#,##0';
            tcCell.alignment = { horizontal: 'right', vertical: 'middle' };
            tcCell.font = { bold: true, size: 11, color: { argb: def.isSummary ? 'FFB91C1C' : 'FF065F46' } };

            for (let c = 1; c <= 11; c += 1) {
                const cell = sheet.getCell(rIdx, c);
                if (def.isSummary) {
                    const bgNormal = def.isBottomDouble ? 'FFDCFCE7' : 'FFE0F2FE';
                    const bgTc = def.isBottomDouble ? 'FF86EFAC' : 'FFBAE6FD';
                    cell.fill = {
                        type: 'pattern',
                        pattern: 'solid',
                        fgColor: { argb: c === 11 ? bgTc : bgNormal },
                    };
                } else if (c === 11) {
                    cell.fill = {
                        type: 'pattern',
                        pattern: 'solid',
                        fgColor: { argb: 'FFECFDF5' },
                    };
                }
                cell.border = {
                    top: { style: 'thin' },
                    left: { style: 'thin' },
                    bottom: { style: def.isBottomDouble ? 'double' : 'thin' },
                    right: { style: 'thin' },
                };
            }
        });

        const sigDateRow = 17;
        sheet.mergeCells(sigDateRow, 7, sigDateRow, 11);
        sheet.getCell(sigDateRow, 7).value = `TP. Hồ Chí Minh, ngày ${dd} tháng ${mm} năm ${yyyy}`;
        sheet.getCell(sigDateRow, 7).font = { italic: true, size: 11 };
        sheet.getCell(sigDateRow, 7).alignment = { horizontal: 'center', vertical: 'middle' };

        const sigRoleRow = 18;
        sheet.mergeCells(sigRoleRow, 1, sigRoleRow, 4);
        sheet.getCell(sigRoleRow, 1).value = 'NGƯỜI LẬP BIỂU';
        sheet.getCell(sigRoleRow, 1).font = { bold: true, size: 11 };
        sheet.getCell(sigRoleRow, 1).alignment = { horizontal: 'center', vertical: 'middle' };

        sheet.mergeCells(sigRoleRow, 7, sigRoleRow, 11);
        sheet.getCell(sigRoleRow, 7).value = schoolInfo.chuc_vu_ky_upper || 'PHÓ HIỆU TRƯỞNG';
        sheet.getCell(sigRoleRow, 7).font = { bold: true, size: 11 };
        sheet.getCell(sigRoleRow, 7).alignment = { horizontal: 'center', vertical: 'middle' };

        const sigNameRow = 22;
        sheet.mergeCells(sigNameRow, 1, sigNameRow, 4);
        sheet.getCell(sigNameRow, 1).value = nguoiLap;
        sheet.getCell(sigNameRow, 1).font = { bold: true, size: 11 };
        sheet.getCell(sigNameRow, 1).alignment = { horizontal: 'center', vertical: 'middle' };

        sheet.mergeCells(sigNameRow, 7, sigNameRow, 11);
        sheet.getCell(sigNameRow, 7).value = schoolInfo.nguoi_ky || '';
        sheet.getCell(sigNameRow, 7).font = { bold: true, size: 11 };
        sheet.getCell(sigNameRow, 7).alignment = { horizontal: 'center', vertical: 'middle' };

        [24, 13, 13, 13, 13, 13, 13, 13, 13, 13, 16].forEach((w, i) => {
            sheet.getColumn(i + 1).width = w;
        });
        sheet.pageSetup.printArea = `A1:K${sigNameRow}`;
    });

    const exportName =
        activitiesToExport.length > 1
            ? `Tong_hop_9_thang_Bong_ban_Tieng_Anh_AI_${namHoc}.xlsx`
            : `Tong_hop_9_thang_${activitiesToExport[0]}_${namHoc}.xlsx`;
    return sendWorkbook(res, workbook, exportName);
});

router.get('/bang-tinh/xuat', financeOnly, async (req, res) => {
    await ensureThietLapTable();
    const systemNamHoc = await getSystemNamHoc();
    const namHoc = req.query.nam_hoc ? String(req.query.nam_hoc) : systemNamHoc;
    const activity = ACTIVITY_CONFIG[req.query.loai_hoat_dong] ? req.query.loai_hoat_dong : 'bong_ban';
    const where = { nam_hoc: namHoc, loai_hoat_dong: activity };
    if (req.query.thang) where.thang = Number(req.query.thang);

    const [schoolInfo, settingsMap, periods] = await Promise.all([
        getSchoolInfoForRef(null),
        getActivitySettingsMap(namHoc),
        KeToanKinhPhiKy.findAll({
            where,
            include: [
                { model: KeToanKinhPhiKhoanThu, as: 'khoan_thu', required: false },
                { model: KeToanKinhPhiBangChi, as: 'bang_chi', required: false },
            ],
        }),
    ]);
    const cfg = settingsMap[activity] || ACTIVITY_CONFIG[activity];
    const rows = sortPeriodsBySchoolMonth(periods.map(serializePeriod));

    const workbook = new ExcelJS.Workbook();
    workbook.creator = schoolInfo.ten_truong;
    const sheet = workbook.addWorksheet(`BẢNG TÍNH ${cfg.shortLabel.toUpperCase()}`, {
        pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
    });

    sheet.mergeCells('A1:D1');
    sheet.getCell('A1').value = schoolInfo.so_gd || 'SỞ GIÁO DỤC VÀ ĐÀO TẠO TP. HỒ CHÍ MINH';
    sheet.getCell('A1').font = { bold: true, size: 11 };
    sheet.mergeCells('E1:L1');
    sheet.getCell('E1').value = 'CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM';
    sheet.getCell('E1').alignment = { horizontal: 'center' };
    sheet.getCell('E1').font = { bold: true, size: 11 };

    sheet.mergeCells('A2:D2');
    sheet.getCell('A2').value = schoolInfo.ten_truong_upper || 'TRƯỜNG THCS VÀ THPT LÊ THỊ HỒNG GẤM';
    sheet.getCell('A2').font = { bold: true, size: 11 };
    sheet.mergeCells('E2:L2');
    sheet.getCell('E2').value = 'Độc lập - Tự do - Hạnh phúc';
    sheet.getCell('E2').alignment = { horizontal: 'center' };
    sheet.getCell('E2').font = { bold: true, underline: true, size: 11 };

    sheet.mergeCells('A4:L4');
    sheet.getCell('A4').value = `BẢNG TÍNH KINH PHÍ ${cfg.label.toUpperCase()}`;
    sheet.getCell('A4').font = { bold: true, size: 14 };
    sheet.getCell('A4').alignment = { horizontal: 'center', vertical: 'middle' };

    const monthSuffix = req.query.thang ? ` - Tháng ${req.query.thang}` : '';
    sheet.mergeCells('A5:L5');
    sheet.getCell('A5').value = `Năm học ${namHoc}${monthSuffix}`;
    sheet.getCell('A5').font = { italic: true, size: 11 };
    sheet.getCell('A5').alignment = { horizontal: 'center' };

    // Header 2 dòng chuẩn Excel (Dòng 7 & 8)
    sheet.getRow(7).values = [
        'THÁNG',
        'SLHS',
        'SỐ TIỀN',
        'TỶ LỆ',
        'XUẤT HĐ',
        'SỐ TIỀN',
        '',
        '',
        '',
        '',
        'GHI CHÚ',
        'NGÀY HĐ',
    ];
    sheet.getRow(8).values = [
        '',
        '',
        '',
        `${cfg.ty_le_trich}%`,
        `${cfg.ty_le_hoa_don}%`,
        `THUẾ ${cfg.ty_le_thue_tndn}%`,
        `CSVC ${cfg.ty_le_csvc}%`,
        'TT',
        'GVCN',
        'BQL',
        '',
        '',
    ];
    sheet.mergeCells('A7:A8');
    sheet.mergeCells('B7:B8');
    sheet.mergeCells('C7:C8');
    sheet.mergeCells('F7:J7');
    sheet.mergeCells('K7:K8');
    sheet.mergeCells('L7:L8');

    for (let r = 7; r <= 8; r += 1) {
        sheet.getRow(r).height = 22;
        for (let c = 1; c <= 12; c += 1) {
            const cell = sheet.getCell(r, c);
            cell.font = { bold: true, size: 10, color: { argb: c === 10 && r === 8 ? 'FF065F46' : 'FF0F172A' } };
            cell.fill = {
                type: 'pattern',
                pattern: 'solid',
                fgColor: { argb: c === 10 && r === 8 ? 'FFD1FAE5' : 'FFEFF6FF' },
            };
            cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
            cell.border = {
                top: { style: 'thin' },
                left: { style: 'thin' },
                bottom: { style: 'thin' },
                right: { style: 'thin' },
            };
        }
    }

    const startDataRow = 9;
    rows.forEach((row, index) => {
        const rIdx = startDataRow + index;
        const th = row.tong_hop || {};
        const code = formatBatchCode(row.thang, row.dot_thu || 1);
        sheet.getRow(rIdx).values = [
            code,
            th.so_hoc_sinh,
            Number(row.doanh_thu_thu_cong) > 0
                ? th.doanh_thu
                : { formula: `B${rIdx}*${Number(row.don_gia) || 0}`, result: th.doanh_thu },
            { formula: `ROUND(C${rIdx}*${Number(row.ty_le_trich) || 0}/100,0)`, result: th.trich_giu_lai },
            { formula: `C${rIdx}-D${rIdx}`, result: th.hoa_don },
            { formula: `ROUND(C${rIdx}*${Number(row.ty_le_thue_tndn) || 0}/100,0)`, result: th.thue_tndn },
            { formula: `ROUND((D${rIdx}-F${rIdx})*${Number(row.ty_le_csvc) || 0}/100,0)`, result: th.co_so_vat_chat },
            Number(th.tien_to_truong) > 0 ? th.tien_to_truong : '',
            Number(th.tien_gvcn) > 0 ? th.tien_gvcn : '',
            { formula: `D${rIdx}-F${rIdx}-G${rIdx}-N(H${rIdx})-N(I${rIdx})`, result: th.quy_bql },
            row.ghi_chu || '',
            dateVn(row.ngay_hoa_don),
        ];

        for (let c = 1; c <= 12; c += 1) {
            const cell = sheet.getCell(rIdx, c);
            cell.border = {
                top: { style: 'thin' },
                left: { style: 'thin' },
                bottom: { style: 'thin' },
                right: { style: 'thin' },
            };
            if (c === 1 || c === 12) cell.alignment = { horizontal: 'center', vertical: 'middle' };
            else if (c === 11) cell.alignment = { horizontal: 'left', vertical: 'middle' };
            else {
                cell.alignment = { horizontal: 'right', vertical: 'middle' };
                cell.numFmt = '#,##0';
            }
            if (c === 10) {
                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFECFDF5' } };
                cell.font = { bold: true, color: { argb: 'FF065F46' } };
            }
        }
    });

    const totalRow = startDataRow + rows.length;
    sheet.mergeCells(totalRow, 1, totalRow, 2);
    sheet.getCell(totalRow, 1).value = 'Tổng cộng';
    const sumFields = [
        'doanh_thu',
        'trich_giu_lai',
        'hoa_don',
        'thue_tndn',
        'co_so_vat_chat',
        'tien_to_truong',
        'tien_gvcn',
        'quy_bql',
    ];
    for (let col = 3; col <= 10; col += 1) {
        const letter = sheet.getColumn(col).letter;
        const field = sumFields[col - 3];
        const result = rows.reduce((sum, r) => sum + asMoney(r.tong_hop?.[field]), 0);
        sheet.getCell(totalRow, col).value = rows.length
            ? { formula: `SUM(${letter}${startDataRow}:${letter}${totalRow - 1})`, result }
            : 0;
    }
    for (let c = 1; c <= 12; c += 1) {
        const cell = sheet.getCell(totalRow, c);
        cell.font = { bold: true, color: { argb: c === 10 ? 'FF065F46' : 'FF1E3A8A' } };
        cell.fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: c === 10 ? 'FFA7F3D0' : 'FFDBEAFE' },
        };
        cell.border = {
            top: { style: 'medium', color: { argb: 'FF0284C7' } },
            left: { style: 'thin' },
            bottom: { style: 'double' },
            right: { style: 'thin' },
        };
        if (c <= 2) cell.alignment = { horizontal: 'center', vertical: 'middle' };
        else if (c <= 10) {
            cell.alignment = { horizontal: 'right', vertical: 'middle' };
            cell.numFmt = '#,##0';
        }
    }

    [12, 10, 16, 15, 16, 14, 14, 13, 14, 16, 16, 14].forEach((w, i) => {
        sheet.getColumn(i + 1).width = w;
    });

    const sigRow = totalRow + 2;
    sheet.mergeCells(sigRow, 1, sigRow, 4);
    sheet.getCell(sigRow, 1).value = 'PHỤ TRÁCH KẾ TOÁN';
    sheet.getCell(sigRow, 1).font = { bold: true };
    sheet.getCell(sigRow, 1).alignment = { horizontal: 'center' };

    sheet.mergeCells(sigRow, 8, sigRow, 12);
    sheet.getCell(sigRow, 8).value = schoolInfo.chuc_vu_ky_upper || schoolInfo.chuc_vu_ky || 'PHÓ HIỆU TRƯỞNG';
    sheet.getCell(sigRow, 8).font = { bold: true };
    sheet.getCell(sigRow, 8).alignment = { horizontal: 'center' };

    const nameRow = sigRow + 4;
    sheet.mergeCells(nameRow, 1, nameRow, 4);
    sheet.getCell(nameRow, 1).value = currentUser(req).name || 'Trần Thị Hồng Cẩm';
    sheet.getCell(nameRow, 1).font = { bold: true };
    sheet.getCell(nameRow, 1).alignment = { horizontal: 'center' };

    sheet.mergeCells(nameRow, 8, nameRow, 12);
    sheet.getCell(nameRow, 8).value = schoolInfo.nguoi_ky || '';
    sheet.getCell(nameRow, 8).font = { bold: true };
    sheet.getCell(nameRow, 8).alignment = { horizontal: 'center' };

    return sendWorkbook(res, workbook, `bang_tinh_${activity}_${namHoc}.xlsx`);
});

router.get('/bao-cao/xuat', financeOnly, async (req, res) => {
    const where = {};
    if (req.query.nam_hoc) where.nam_hoc = String(req.query.nam_hoc);
    if (ACTIVITY_CONFIG[req.query.loai_hoat_dong]) where.loai_hoat_dong = req.query.loai_hoat_dong;
    if (req.query.thang) where.thang = Number(req.query.thang);
    const schoolInfo = await getSchoolInfoForRef(null);
    const periods = await KeToanKinhPhiKy.findAll({
        where,
        include: [
            { model: KeToanKinhPhiKhoanThu, as: 'khoan_thu', required: false },
            { model: KeToanKinhPhiBangChi, as: 'bang_chi', required: false },
        ],
        order: [['loai_hoat_dong', 'ASC'], ['nam', 'ASC'], ['thang', 'ASC'], ['id', 'ASC']],
    });
    const rows = sortPeriodsBySchoolMonth(periods.map(serializePeriod));
    const workbook = new ExcelJS.Workbook();
    workbook.creator = schoolInfo.ten_truong;
    const sheet = workbook.addWorksheet('TỔNG HỢP KINH PHÍ', { pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true } });
    const monthSuffix = req.query.thang ? ` - Tháng ${String(req.query.thang).padStart(2, '0')}` : '';
    applySheetHeader(sheet, 'BÁO CÁO TỔNG HỢP KINH PHÍ HOẠT ĐỘNG', `Năm học ${req.query.nam_hoc || 'Tất cả'}${monthSuffix}`, schoolInfo);
    sheet.getRow(7).values = ['STT', 'Hoạt động', 'Đợt thu', 'Tháng', 'Số HS', 'Doanh thu', 'Thuế', 'CSVC', 'Tổ trưởng', 'GVCN', 'Quỹ BQL', 'Đã lập bảng chi', 'Còn lại'];
    rows.forEach((row, index) => {
        sheet.getRow(8 + index).values = [
            index + 1,
            ACTIVITY_CONFIG[row.loai_hoat_dong].shortLabel,
            row.ten_dot,
            row.thang ? `${String(row.thang).padStart(2, '0')}/${row.nam}` : '',
            row.tong_hop.so_hoc_sinh,
            row.tong_hop.doanh_thu,
            row.tong_hop.thue_tndn,
            row.tong_hop.co_so_vat_chat,
            row.tong_hop.tien_to_truong,
            row.tong_hop.tien_gvcn,
            row.tong_hop.quy_bql,
            row.tong_hop.da_lap_bang_chi,
            row.tong_hop.con_lai_chua_chi,
        ];
        for (let col = 6; col <= 13; col += 1) sheet.getCell(8 + index, col).numFmt = '#,##0" đ"';
    });
    const totalRow = 8 + rows.length;
    sheet.mergeCells(totalRow, 1, totalRow, 5);
    sheet.getCell(totalRow, 1).value = 'TỔNG CỘNG';
    sheet.getCell(totalRow, 1).font = { bold: true };
    for (let col = 6; col <= 13; col += 1) {
        const letter = sheet.getColumn(col).letter;
        const field = [
            'doanh_thu', 'thue_tndn', 'co_so_vat_chat', 'tien_to_truong',
            'tien_gvcn', 'quy_bql', 'da_lap_bang_chi', 'con_lai_chua_chi',
        ][col - 6];
        const result = rows.reduce((sum, row) => sum + asMoney(row.tong_hop[field]), 0);
        sheet.getCell(totalRow, col).value = rows.length
            ? { formula: `SUM(${letter}8:${letter}${totalRow - 1})`, result }
            : 0;
        sheet.getCell(totalRow, col).numFmt = '#,##0" đ"';
        sheet.getCell(totalRow, col).font = { bold: true };
    }
    styleTable(sheet, 7, totalRow, 13);
    [7, 15, 26, 11, 10, 17, 15, 15, 15, 15, 17, 17, 17].forEach((width, i) => { sheet.getColumn(i + 1).width = width; });
    return sendWorkbook(res, workbook, `bao_cao_kinh_phi_${req.query.nam_hoc || 'tat_ca'}.xlsx`);
});

router.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    console.error('KinhPhiHoatDong API error:', err);
    return res.status(500).json({ ok: false, error: 'Không thể xử lý yêu cầu kinh phí hoạt động', detail: err.message });
});

module.exports = router;
