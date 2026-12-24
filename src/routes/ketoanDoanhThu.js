const express = require('express');
const { Op } = require('sequelize');
const ExcelJS = require('exceljs');
const {
    sequelize,
    HocSinh,
    GiaoVien,
    CauHinhHeThong,
    KeToanKyTongHop,
    KeToanNguoiNhan,
    KeToanLichSuThietLap,
    KeToanDoanhThuNamHoc,
    KeToanDoanhThuThang,
    KeToanBqlThanhVien,
    KeToanGvcnLop,
} = require('../models');
const { loginRequired } = require('../middleware/auth');
const { resolveSchoolInfoForDate } = require('../utils/schoolInfo');
const { numberToVietnameseWords } = require('../utils/kinhPhiHoatDong');
const { getReportMaxAllowedDate, checkAttendanceFinalizedForRange } = require('../utils/attendanceCheck');
const {
    DEFAULT_DON_GIA_BAN_TRU,
    DEFAULT_TY_LE_QLBT,
    DEFAULT_TY_LE_THUE,
    DEFAULT_PHU_CAP_GVCN_CO_DINH,
    DEFAULT_PHU_CAP_GVCN_MOI_HS,
    DEFAULT_BQL_MEMBERS,
    DEFAULT_GVCN_2026_2027,
    getLastDayOfMonthYMD,
    buildSchoolYearMonths,
    naturalClassSort,
    isStudentEnrolledAtDate,
    calculateBqlPayouts,
    calculateGvcnPayouts,
    calculateDoanhThuMonthRow,
} = require('../utils/doanhThuBanTru');

const router = express.Router();

const isSuperAdminUser = (req) => {
    const u = req.user || req.session?.user;
    if (!u) return false;
    return Boolean(u.is_superuser === true || u.role === 'super_admin');
};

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
        error: 'Chỉ Super Admin và Kế toán mới có quyền xem và chỉnh sửa Doanh thu & Quản lý bán trú',
    });
};

const ketoanOrAdmin = [loginRequired, requireSuperAdminOrKeToan];

function normalizePersonKey(name) {
    return String(name || '')
        .normalize('NFC')
        .trim()
        .replace(/\s+/g, ' ')
        .toLowerCase();
}

async function logDoanhThuAction(hanhDong, noiDung, req) {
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
        console.warn('Lỗi ghi log DoanhThu:', err.message);
    }
}

async function resolveDefaultNamHoc(queryNamHoc) {
    if (queryNamHoc && String(queryNamHoc).trim()) return String(queryNamHoc).trim();
    const cfg = await CauHinhHeThong.findByPk(1);
    return cfg?.nam_hoc || '2026-2027';
}

async function ensureNamHocConfig(namHoc) {
    const [cfg] = await KeToanDoanhThuNamHoc.findOrCreate({
        where: { nam_hoc: namHoc },
        defaults: {
            nam_hoc: namHoc,
            don_gia_ban_tru: DEFAULT_DON_GIA_BAN_TRU,
            ty_le_qlbt: DEFAULT_TY_LE_QLBT,
            ty_le_thue: DEFAULT_TY_LE_THUE,
            phu_cap_gvcn_co_dinh: DEFAULT_PHU_CAP_GVCN_CO_DINH,
            phu_cap_gvcn_moi_hs: DEFAULT_PHU_CAP_GVCN_MOI_HS,
            ton_dau: 0,
            ghi_chu: '',
        },
    });
    return cfg;
}

async function buildTeacherBankLookup() {
    const [gvs, recentNns] = await Promise.all([
        GiaoVien.findAll({ attributes: ['id', 'ho_ten', 'so_tai_khoan'], raw: true }),
        KeToanNguoiNhan.findAll({
            attributes: ['ho_ten', 'so_tai_khoan', 'nhan_su_id'],
            order: [['id', 'DESC']],
            raw: true,
        }),
    ]);

    const byName = {};
    gvs.forEach((g) => {
        const key = normalizePersonKey(g.ho_ten);
        if (!key) return;
        byName[key] = {
            nhan_su_id: g.id,
            so_tai_khoan: g.so_tai_khoan ? String(g.so_tai_khoan).trim() : '',
        };
    });
    recentNns.forEach((nn) => {
        const key = normalizePersonKey(nn.ho_ten);
        if (!key) return;
        const stk = nn.so_tai_khoan ? String(nn.so_tai_khoan).trim() : '';
        if (!byName[key]) {
            byName[key] = {
                nhan_su_id: nn.nhan_su_id || null,
                so_tai_khoan: stk,
            };
        } else if (!byName[key].so_tai_khoan && stk) {
            byName[key].so_tai_khoan = stk;
        }
    });
    return { byName, gvs };
}

function toMonthSortKey(nam, thang) {
    return Number(nam) * 100 + Number(thang);
}

async function ensureBqlForMonth(namHoc, nam, thang, bankLookup = null) {
    const existing = await KeToanBqlThanhVien.findAll({
        where: { nam_hoc: namHoc, nam, thang },
        order: [['stt', 'ASC'], ['id', 'ASC']],
    });
    if (existing.length > 0) return existing;

    const lookup = bankLookup || (await buildTeacherBankLookup());

    // Tìm tháng gần nhất trước đó trong cùng năm học để kế thừa thành viên & hệ số
    const allInYear = await KeToanBqlThanhVien.findAll({
        where: { nam_hoc: namHoc },
        order: [['nam', 'ASC'], ['thang', 'ASC'], ['stt', 'ASC'], ['id', 'ASC']],
        raw: true,
    });

    const targetKey = toMonthSortKey(nam, thang);
    let sourceRows = null;
    if (allInYear.length > 0) {
        const grouped = new Map();
        allInYear.forEach((r) => {
            const k = toMonthSortKey(r.nam, r.thang);
            if (!grouped.has(k)) grouped.set(k, []);
            grouped.get(k).push(r);
        });
        const priorKeys = Array.from(grouped.keys())
            .filter((k) => k < targetKey)
            .sort((a, b) => b - a);
        if (priorKeys.length > 0) {
            sourceRows = grouped.get(priorKeys[0]);
        } else {
            const anyKeys = Array.from(grouped.keys()).sort((a, b) => a - b);
            sourceRows = grouped.get(anyKeys[0]);
        }
    }

    const template = sourceRows
        ? sourceRows.map((r, idx) => ({
            nam_hoc: namHoc,
            nam,
            thang,
            stt: r.stt || idx + 1,
            nhan_su_id: r.nhan_su_id || lookup.byName[normalizePersonKey(r.ho_ten)]?.nhan_su_id || null,
            ho_ten: r.ho_ten,
            nhiem_vu: r.nhiem_vu || '',
            he_so: parseFloat(r.he_so) || 0.5,
            dieu_chinh_lam_tron: 0,
            so_tai_khoan:
                (r.so_tai_khoan && String(r.so_tai_khoan).trim()) ||
                lookup.byName[normalizePersonKey(r.ho_ten)]?.so_tai_khoan ||
                '',
            ghi_chu: '',
            kich_hoat: r.kich_hoat !== false,
        }))
        : DEFAULT_BQL_MEMBERS.map((m, idx) => {
            const matched = lookup.byName[normalizePersonKey(m.ho_ten)];
            return {
                nam_hoc: namHoc,
                nam,
                thang,
                stt: m.stt || idx + 1,
                nhan_su_id: matched?.nhan_su_id || null,
                ho_ten: m.ho_ten,
                nhiem_vu: m.nhiem_vu,
                he_so: m.he_so,
                dieu_chinh_lam_tron: 0,
                so_tai_khoan: matched?.so_tai_khoan || m.so_tai_khoan || '',
                ghi_chu: '',
                kich_hoat: true,
            };
        });

    await KeToanBqlThanhVien.bulkCreate(template);
    return KeToanBqlThanhVien.findAll({
        where: { nam_hoc: namHoc, nam, thang },
        order: [['stt', 'ASC'], ['id', 'ASC']],
    });
}

async function ensureGvcnForMonth(namHoc, nam, thang, sortedClasses, bankLookup = null) {
    const existing = await KeToanGvcnLop.findAll({
        where: { nam_hoc: namHoc, nam, thang },
        order: [['stt', 'ASC'], ['id', 'ASC']],
    });

    const existingClassSet = new Set(existing.map((r) => r.lop));
    const missingClasses = sortedClasses.filter((c) => !existingClassSet.has(c));
    if (existing.length > 0 && missingClasses.length === 0) {
        return existing.sort((a, b) => naturalClassSort(a.lop, b.lop));
    }

    const lookup = bankLookup || (await buildTeacherBankLookup());

    // Lấy dữ liệu tháng gần nhất để kế thừa GVCN theo từng lớp
    const allInYear = await KeToanGvcnLop.findAll({
        where: { nam_hoc: namHoc },
        order: [['nam', 'ASC'], ['thang', 'ASC']],
        raw: true,
    });
    const targetKey = toMonthSortKey(nam, thang);
    const priorByClass = {};
    allInYear.forEach((r) => {
        const k = toMonthSortKey(r.nam, r.thang);
        if (k < targetKey) {
            priorByClass[r.lop] = r;
        } else if (!priorByClass[r.lop] && k !== targetKey) {
            priorByClass[r.lop] = r;
        }
    });

    const defaultByClass = {};
    DEFAULT_GVCN_2026_2027.forEach((d) => {
        defaultByClass[d.lop] = d;
    });

    const toCreate = missingClasses.map((lop, idx) => {
        const prior = priorByClass[lop];
        const def = defaultByClass[lop];
        const hoTen = prior ? prior.ho_ten : (def?.ho_ten || '');
        const matched = hoTen ? lookup.byName[normalizePersonKey(hoTen)] : null;
        return {
            nam_hoc: namHoc,
            nam,
            thang,
            stt: existing.length + idx + 1,
            lop,
            nhan_su_id: prior?.nhan_su_id || matched?.nhan_su_id || null,
            ho_ten: hoTen,
            phu_cap_co_dinh: prior?.phu_cap_co_dinh ?? null,
            so_hs_override: null,
            so_tai_khoan:
                (prior?.so_tai_khoan && String(prior.so_tai_khoan).trim()) ||
                matched?.so_tai_khoan ||
                def?.so_tai_khoan ||
                '',
            ghi_chu: '',
            kich_hoat: prior ? prior.kich_hoat !== false : true,
        };
    });

    if (toCreate.length > 0) {
        await KeToanGvcnLop.bulkCreate(toCreate, { ignoreDuplicates: true });
    }

    const finalRows = await KeToanGvcnLop.findAll({
        where: { nam_hoc: namHoc, nam, thang },
    });
    return finalRows.sort((a, b) => naturalClassSort(a.lop, b.lop));
}

function getAllSortedClasses(allHs = []) {
    const classSet = new Set();
    DEFAULT_GVCN_2026_2027.forEach((d) => classSet.add(d.lop));
    allHs.forEach((h) => {
        if (h.lop && String(h.lop).trim()) {
            classSet.add(String(h.lop).trim());
        }
    });
    return Array.from(classSet).sort(naturalClassSort);
}

function computeEndOfMonthClassCounts(allHs, sortedClasses, nam, thang, todayVN) {
    const mStr = String(thang).padStart(2, '0');
    const firstDay = `${nam}-${mStr}-01`;
    const lastDay = getLastDayOfMonthYMD(nam, thang);
    const isFuture = firstDay > todayVN;
    const isPartial = !isFuture && lastDay > todayVN;
    const effectiveDate = isPartial ? todayVN : lastDay;

    const classCountsMap = {};
    let totalHs = 0;
    sortedClasses.forEach((c) => {
        classCountsMap[c] = 0;
    });

    if (!isFuture) {
        allHs.forEach((h) => {
            const lop = String(h.lop || '').trim();
            if (!lop) return;
            if (isStudentEnrolledAtDate(h, effectiveDate)) {
                classCountsMap[lop] = (classCountsMap[lop] || 0) + 1;
                totalHs += 1;
            }
        });
    }

    return {
        first_day: firstDay,
        last_day: lastDay,
        effective_date: effectiveDate,
        is_future: isFuture,
        is_partial: isPartial,
        classCountsMap,
        totalHs,
    };
}

// Tháng 12 được mở chốt/kết xuất sớm theo ngày hiện tại để phục vụ báo cáo chi tiêu cuối năm
function isMonthUnlockedForReport(nam, thang, maxAllowedDate) {
    const firstDay = `${nam}-${String(thang).padStart(2, '0')}-01`;
    const lastDay = getLastDayOfMonthYMD(nam, thang);
    if (Number(thang) === 12) {
        return firstDay <= maxAllowedDate;
    }
    return lastDay <= maxAllowedDate;
}

function getEffectiveMonthCheckEnd(nam, thang, maxAllowedDate) {
    const lastDay = getLastDayOfMonthYMD(nam, thang);
    if (Number(thang) === 12 && lastDay > maxAllowedDate) {
        return maxAllowedDate;
    }
    return lastDay;
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. GET /api/ketoan/doanh-thu/tong-quan (Sheet 1: Bảng Doanh thu & Cân đối)
// ─────────────────────────────────────────────────────────────────────────────
router.get('/doanh-thu/tong-quan', ketoanOrAdmin, async (req, res) => {
    try {
        const namHoc = await resolveDefaultNamHoc(req.query.nam_hoc);
        const [cfg, dtRows, kyList, allHs, maxAllowedInfo, bankLookup] = await Promise.all([
            ensureNamHocConfig(namHoc),
            KeToanDoanhThuThang.findAll({ where: { nam_hoc: namHoc }, raw: true }),
            KeToanKyTongHop.findAll({
                where: {
                    ten_ky: { [Op.notILike]: '%hệ thống%' },
                    [Op.or]: [{ created_by_name: null }, { created_by_name: { [Op.ne]: 'Hệ thống' } }],
                },
                order: [['tu_ngay', 'ASC'], ['id', 'ASC']],
                raw: true,
            }),
            HocSinh.findAll({
                attributes: ['id', 'lop', 'dang_hoc', 'ngay_vao', 'ngay_rut'],
                raw: true,
            }),
            getReportMaxAllowedDate(),
            buildTeacherBankLookup(),
        ]);

        const todayVN = maxAllowedInfo.todayVN;
        const maxAllowedDate = maxAllowedInfo.maxAllowedDate;
        const schoolMonths = buildSchoolYearMonths(namHoc);
        const sortedClasses = getAllSortedClasses(allHs);

        const dtMap = {};
        dtRows.forEach((r) => {
            dtMap[`${r.nam}-${String(r.thang).padStart(2, '0')}`] = r;
        });

        // Map Kỳ chi trả công tác bán trú vào từng tháng (dựa vào tu_ngay của kỳ)
        const kyByMonth = {};
        kyList.forEach((k) => {
            if (!k.tu_ngay) return;
            const ym = String(k.tu_ngay).slice(0, 7);
            if (!kyByMonth[ym]) {
                kyByMonth[ym] = { tong_tien: 0, kys: [] };
            }
            kyByMonth[ym].tong_tien += parseFloat(k.tong_tien) || 0;
            kyByMonth[ym].kys.push({
                id: k.id,
                ten_ky: k.ten_ky,
                tu_ngay: k.tu_ngay,
                den_ngay: k.den_ngay,
                trang_thai: k.trang_thai,
                tong_tien: parseFloat(k.tong_tien) || 0,
            });
        });

        const donGiaBanTru = parseFloat(cfg.don_gia_ban_tru) || DEFAULT_DON_GIA_BAN_TRU;
        const tyLeQlbt = parseFloat(cfg.ty_le_qlbt) || DEFAULT_TY_LE_QLBT;
        const tyLeThue = parseFloat(cfg.ty_le_thue) || DEFAULT_TY_LE_THUE;
        const phuCapGvcnCoDinh = parseFloat(cfg.phu_cap_gvcn_co_dinh) || DEFAULT_PHU_CAP_GVCN_CO_DINH;
        const phuCapGvcnMoiHs = parseFloat(cfg.phu_cap_gvcn_moi_hs) || DEFAULT_PHU_CAP_GVCN_MOI_HS;
        const tonDau = Math.round(parseFloat(cfg.ton_dau) || 0);

        const monthsResult = [];
        const totals = {
            so_hs_trung_binh: 0,
            tong_so_hs_thuc_thu: 0,
            tien_thu_thuc_te: 0,
            thue_2: 0,
            tien_sau_thue: 0,
            qlbt_35: 0,
            dvpvbt_65: 0,
            chi_bp_truc_tiep: 0,
            chi_gvcn: 0,
            chi_khac: 0,
            cong_chi: 0,
            con_lai_phat_sinh: 0,
            ton_dau: tonDau,
            so_du_luy_ke: tonDau,
        };

        let activeMonthCountForHs = 0;
        let sumHsActiveMonths = 0;

        for (const m of schoolMonths) {
            const saved = dtMap[m.key] || null;
            const rawSavedTienThu = saved ? parseFloat(saved.tien_thu_thuc_te) || 0 : 0;
            const savedSoHsThucThu = saved ? Math.max(0, parseInt(saved.so_hs_thuc_thu, 10) || 0) : 0;
            const soHsThucThu =
                savedSoHsThucThu > 0
                    ? savedSoHsThucThu
                    : rawSavedTienThu > 0 && donGiaBanTru > 0
                        ? Math.round(rawSavedTienThu / donGiaBanTru)
                        : 0;
            const chiKhac = saved ? parseFloat(saved.chi_khac) || 0 : 0;
            const isCompletedMonth = isMonthUnlockedForReport(m.nam, m.thang, maxAllowedDate);
            const hsStats = isCompletedMonth
                ? computeEndOfMonthClassCounts(allHs, sortedClasses, m.nam, m.thang, todayVN)
                : {
                    first_day: m.first_day,
                    last_day: m.last_day,
                    effective_date: m.last_day,
                    is_future: true,
                    is_partial: false,
                    classCountsMap: {},
                    totalHs: 0,
                };

            const kyInfo = isCompletedMonth ? (kyByMonth[m.key] || null) : null;
            const chiBpTrucTiep = kyInfo ? Math.round(kyInfo.tong_tien) : 0;

            // Chỉ tính Chi GVCN và cho phép nhập doanh thu khi tháng đó đã kết thúc (last_day <= maxAllowedDate)
            let chiGvcn = 0;
            if (isCompletedMonth) {
                const gvcnRows = await ensureGvcnForMonth(namHoc, m.nam, m.thang, sortedClasses, bankLookup);
                const gvcnSummary = calculateGvcnPayouts(
                    gvcnRows.map((r) => r.toJSON()),
                    hsStats.classCountsMap,
                    {
                        phu_cap_gvcn_co_dinh: phuCapGvcnCoDinh,
                        phu_cap_gvcn_moi_hs: phuCapGvcnMoiHs,
                    }
                );
                chiGvcn = gvcnSummary.tong_tien_lanh;
            }

            const calc = calculateDoanhThuMonthRow({
                soHsThucThu: isCompletedMonth ? soHsThucThu : 0,
                tienThuThucTe: isCompletedMonth ? soHsThucThu * donGiaBanTru : 0,
                chiBpTrucTiep,
                chiGvcn,
                chiKhac: isCompletedMonth ? chiKhac : 0,
                soHsCuoiThang: isCompletedMonth ? hsStats.totalHs : 0,
                donGiaBanTru,
                tyLeQlbt,
                tyLeThue,
            });

            if (isCompletedMonth && hsStats.totalHs > 0) {
                activeMonthCountForHs += 1;
                sumHsActiveMonths += hsStats.totalHs;
            }

            totals.tong_so_hs_thuc_thu += calc.so_hs_thuc_thu;
            totals.tien_thu_thuc_te += calc.tien_thu_thuc_te;
            totals.thue_2 += calc.thue_2;
            totals.tien_sau_thue += calc.tien_sau_thue;
            totals.qlbt_35 += calc.qlbt_35;
            totals.dvpvbt_65 += calc.dvpvbt_65;
            totals.chi_bp_truc_tiep += calc.chi_bp_truc_tiep;
            totals.chi_gvcn += calc.chi_gvcn;
            totals.chi_khac += calc.chi_khac;
            totals.cong_chi += calc.cong_chi;
            totals.con_lai_phat_sinh += calc.con_lai;

            monthsResult.push({
                ...m,
                is_completed: isCompletedMonth,
                is_future: hsStats.is_future,
                is_partial: hsStats.is_partial,
                effective_hs_date: hsStats.effective_date,
                ...calc,
                ghi_chu: saved?.ghi_chu || '',
                nguoi_cap_nhat_ten: saved?.nguoi_cap_nhat_ten || '',
                ky_chi_tra: kyInfo?.kys || [],
            });
        }

        totals.so_hs_trung_binh = activeMonthCountForHs > 0 ? Math.round(sumHsActiveMonths / activeMonthCountForHs) : 0;
        totals.so_du_luy_ke = tonDau + totals.con_lai_phat_sinh;

        return res.json({
            ok: true,
            nam_hoc: namHoc,
            today: todayVN,
            max_allowed_date: maxAllowedDate,
            config: {
                nam_hoc: namHoc,
                don_gia_ban_tru: donGiaBanTru,
                ty_le_qlbt: tyLeQlbt,
                ty_le_thue: tyLeThue,
                phu_cap_gvcn_co_dinh: phuCapGvcnCoDinh,
                phu_cap_gvcn_moi_hs: phuCapGvcnMoiHs,
                ton_dau: tonDau,
                ghi_chu: cfg.ghi_chu || '',
            },
            months: monthsResult,
            totals,
        });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err.message });
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. PUT /api/ketoan/doanh-thu/cau-hinh (Lưu Tồn đầu & đơn giá cấu hình)
// ─────────────────────────────────────────────────────────────────────────────
router.put('/doanh-thu/cau-hinh', ketoanOrAdmin, async (req, res) => {
    try {
        const namHoc = await resolveDefaultNamHoc(req.body.nam_hoc);
        const cfg = await ensureNamHocConfig(namHoc);
        const {
            don_gia_ban_tru,
            ty_le_qlbt,
            ty_le_thue,
            phu_cap_gvcn_co_dinh,
            phu_cap_gvcn_moi_hs,
            ton_dau,
            ghi_chu,
        } = req.body;

        const updates = {};
        if (don_gia_ban_tru !== undefined) updates.don_gia_ban_tru = Math.max(0, parseFloat(don_gia_ban_tru) || 0);
        if (ty_le_qlbt !== undefined) updates.ty_le_qlbt = Math.min(100, Math.max(0, parseFloat(ty_le_qlbt) || 0));
        if (ty_le_thue !== undefined) updates.ty_le_thue = Math.min(100, Math.max(0, parseFloat(ty_le_thue) || 0));
        if (phu_cap_gvcn_co_dinh !== undefined) updates.phu_cap_gvcn_co_dinh = Math.max(0, parseFloat(phu_cap_gvcn_co_dinh) || 0);
        if (phu_cap_gvcn_moi_hs !== undefined) updates.phu_cap_gvcn_moi_hs = Math.max(0, parseFloat(phu_cap_gvcn_moi_hs) || 0);
        if (ton_dau !== undefined) updates.ton_dau = parseFloat(ton_dau) || 0;
        if (ghi_chu !== undefined) updates.ghi_chu = String(ghi_chu || '');

        await cfg.update(updates);
        await logDoanhThuAction(
            'CAP_NHAT_CAU_HINH_DOANH_THU',
            `Cập nhật cấu hình Doanh thu bán trú NH ${namHoc} (Tồn đầu: ${(parseFloat(cfg.ton_dau) || 0).toLocaleString('vi-VN')}đ)`,
            req
        );

        return res.json({ ok: true, config: cfg });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err.message });
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. PUT /api/ketoan/doanh-thu/thang (Lưu Tiền thu thực tế & Chi khác ở Bảng 1)
// ─────────────────────────────────────────────────────────────────────────────
router.put('/doanh-thu/thang', ketoanOrAdmin, async (req, res) => {
    const t = await sequelize.transaction();
    try {
        const namHoc = await resolveDefaultNamHoc(req.body.nam_hoc);
        const user = req.user || {};
        const userName = user.fullname || user.username || 'Kế toán';

        const cfg = await ensureNamHocConfig(namHoc);
        const donGiaBanTru = parseFloat(cfg.don_gia_ban_tru) || DEFAULT_DON_GIA_BAN_TRU;
        const maxAllowedInfo = await getReportMaxAllowedDate();
        const maxAllowedDate = maxAllowedInfo.maxAllowedDate;

        const items = Array.isArray(req.body.items)
            ? req.body.items
            : [
                {
                    nam: req.body.nam,
                    thang: req.body.thang,
                    so_hs_thuc_thu: req.body.so_hs_thuc_thu,
                    chi_khac: req.body.chi_khac,
                    ghi_chu: req.body.ghi_chu,
                },
            ];

        for (const item of items) {
            const nam = parseInt(item.nam, 10);
            const thang = parseInt(item.thang, 10);
            if (!nam || !thang || thang < 1 || thang > 12) continue;

            const lastDay = getLastDayOfMonthYMD(nam, thang);
            const soHsThucThu = Math.max(0, Math.round(parseInt(item.so_hs_thuc_thu, 10) || 0));
            const tienThu = Math.round(soHsThucThu * donGiaBanTru);
            const chiKhacTotal = Math.max(0, Math.round(parseFloat(item.chi_khac) || 0));

            if (!isMonthUnlockedForReport(nam, thang, maxAllowedDate)) {
                if (soHsThucThu > 0 || chiKhacTotal > 0) {
                    await t.rollback();
                    return res.status(400).json({
                        ok: false,
                        error: `Tháng ${String(thang).padStart(2, '0')}/${nam} chưa kết thúc (chỉ cho phép chốt số liệu đến hết ngày ${maxAllowedDate.split('-').reverse().join('/')}). Không thể nhập doanh thu trước cho tháng chưa kết thúc.`,
                    });
                }
                continue;
            }
            const ghiChu = item.ghi_chu !== undefined ? String(item.ghi_chu || '') : undefined;

            const [row, created] = await KeToanDoanhThuThang.findOrCreate({
                where: { nam_hoc: namHoc, nam, thang },
                defaults: {
                    nam_hoc: namHoc,
                    nam,
                    thang,
                    so_hs_thuc_thu: soHsThucThu,
                    tien_thu_thuc_te: tienThu,
                    chi_khac: chiKhacTotal,
                    ghi_chu: ghiChu || '',
                    nguoi_cap_nhat_id: user.id || null,
                    nguoi_cap_nhat_ten: userName,
                },
                transaction: t,
            });

            if (!created) {
                const upd = {
                    so_hs_thuc_thu: soHsThucThu,
                    tien_thu_thuc_te: tienThu,
                    nguoi_cap_nhat_id: user.id || null,
                    nguoi_cap_nhat_ten: userName,
                };
                if (item.chi_khac !== undefined) {
                    upd.chi_khac = chiKhacTotal;
                }
                if (ghiChu !== undefined) upd.ghi_chu = ghiChu;
                await row.update(upd, { transaction: t });
            }
        }

        await t.commit();
        await logDoanhThuAction(
            'CAP_NHAT_DOANH_THU_THANG',
            `Cập nhật doanh thu thực tế bán trú (${items.length} tháng) NH ${namHoc}`,
            req
        );

        return res.json({ ok: true, message: 'Đã lưu doanh thu bán trú thành công' });
    } catch (err) {
        await t.rollback();
        return res.status(500).json({ ok: false, error: err.message });
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. GET /api/ketoan/doanh-thu/bql (Sheet 2: Chi Ban Quản lý 35% theo hệ số)
// ─────────────────────────────────────────────────────────────────────────────
router.get('/doanh-thu/bql', ketoanOrAdmin, async (req, res) => {
    try {
        const namHoc = await resolveDefaultNamHoc(req.query.nam_hoc);
        const schoolMonths = buildSchoolYearMonths(namHoc);
        const reqThang = parseInt(req.query.thang, 10) || schoolMonths[0].thang;
        const reqNam =
            parseInt(req.query.nam, 10) ||
            schoolMonths.find((m) => m.thang === reqThang)?.nam ||
            schoolMonths[0].nam;

        const ymKey = `${reqNam}-${String(reqThang).padStart(2, '0')}`;
        const [cfg, dtRow, bankLookup, maxAllowedInfo, kyList, allHs] = await Promise.all([
            ensureNamHocConfig(namHoc),
            KeToanDoanhThuThang.findOne({ where: { nam_hoc: namHoc, nam: reqNam, thang: reqThang }, raw: true }),
            buildTeacherBankLookup(),
            getReportMaxAllowedDate(),
            KeToanKyTongHop.findAll({
                where: {
                    ten_ky: { [Op.notILike]: '%hệ thống%' },
                    [Op.or]: [{ created_by_name: null }, { created_by_name: { [Op.ne]: 'Hệ thống' } }],
                },
                raw: true,
            }),
            HocSinh.findAll({
                attributes: ['id', 'lop', 'dang_hoc', 'ngay_vao', 'ngay_rut'],
                raw: true,
            }),
        ]);

        const lastDay = getLastDayOfMonthYMD(reqNam, reqThang);
        if (!isMonthUnlockedForReport(reqNam, reqThang, maxAllowedInfo.maxAllowedDate)) {
            return res.status(400).json({
                ok: false,
                error: `Tháng ${String(reqThang).padStart(2, '0')}/${reqNam} chưa kết thúc (hiện chỉ cho phép thống kê đến tối đa ngày ${maxAllowedInfo.maxAllowedDate.split('-').reverse().join('/')}). Vui lòng chọn các tháng đã kết thúc.`,
            });
        }

        const membersModel = await ensureBqlForMonth(namHoc, reqNam, reqThang, bankLookup);
        const donGiaBanTru = parseFloat(cfg.don_gia_ban_tru) || DEFAULT_DON_GIA_BAN_TRU;
        const savedSoHsThucThu = dtRow ? Math.max(0, parseInt(dtRow.so_hs_thuc_thu, 10) || 0) : 0;
        const doanhThuThang =
            savedSoHsThucThu > 0
                ? Math.round(savedSoHsThucThu * donGiaBanTru)
                : dtRow
                    ? parseFloat(dtRow.tien_thu_thuc_te) || 0
                    : 0;
        const tyLeQlbt = parseFloat(cfg.ty_le_qlbt) || DEFAULT_TY_LE_QLBT;
        const tyLeThue = cfg.ty_le_thue !== undefined && cfg.ty_le_thue !== null ? parseFloat(cfg.ty_le_thue) : DEFAULT_TY_LE_THUE;

        // Tính tổng đã chi DVPVBT (65%) của tháng = Chi BP trực tiếp + Chi GVCN + Chi khác
        const chiBpTrucTiep = Math.round(
            kyList
                .filter((k) => k.tu_ngay && String(k.tu_ngay).slice(0, 7) === ymKey)
                .reduce((s, k) => s + (parseFloat(k.tong_tien) || 0), 0)
        );
        const sortedClasses = getAllSortedClasses(allHs);
        const hsStats = computeEndOfMonthClassCounts(allHs, sortedClasses, reqNam, reqThang, maxAllowedInfo.todayVN);
        const phuCapGvcnCoDinh = parseFloat(cfg.phu_cap_gvcn_co_dinh) || DEFAULT_PHU_CAP_GVCN_CO_DINH;
        const phuCapGvcnMoiHs = parseFloat(cfg.phu_cap_gvcn_moi_hs) || DEFAULT_PHU_CAP_GVCN_MOI_HS;
        const gvcnRows = await ensureGvcnForMonth(namHoc, reqNam, reqThang, sortedClasses, bankLookup);
        const gvcnSummary = calculateGvcnPayouts(
            gvcnRows.map((r) => r.toJSON()),
            hsStats.classCountsMap,
            {
                phu_cap_gvcn_co_dinh: phuCapGvcnCoDinh,
                phu_cap_gvcn_moi_hs: phuCapGvcnMoiHs,
            }
        );
        const chiGvcn = gvcnSummary.tong_tien_lanh;
        const chiKhac = dtRow ? Math.round(parseFloat(dtRow.chi_khac) || 0) : 0;
        const daChiDvbt = chiBpTrucTiep + chiGvcn + chiKhac;

        const calc = calculateBqlPayouts(
            doanhThuThang,
            tyLeQlbt,
            membersModel.map((m) => m.toJSON()),
            tyLeThue,
            daChiDvbt
        );

        const effectiveCheckEnd = getEffectiveMonthCheckEnd(reqNam, reqThang, maxAllowedInfo.maxAllowedDate);
        const chotCheck = await checkAttendanceFinalizedForRange(
            `${reqNam}-${String(reqThang).padStart(2, '0')}-01`,
            effectiveCheckEnd
        );

        return res.json({
            ok: true,
            nam_hoc: namHoc,
            nam: reqNam,
            thang: reqThang,
            last_day: lastDay,
            max_allowed_date: maxAllowedInfo.maxAllowedDate,
            can_export: chotCheck.ok,
            export_block_reason: chotCheck.ok ? '' : chotCheck.error_message,
            chi_bp_truc_tiep: chiBpTrucTiep,
            chi_gvcn: chiGvcn,
            chi_khac: chiKhac,
            ...calc,
            giao_vien_list: bankLookup.gvs,
        });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err.message });
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. PUT /api/ketoan/doanh-thu/bql/luu-danh-sach (Lưu danh sách & hệ số BQL)
// ─────────────────────────────────────────────────────────────────────────────
router.put('/doanh-thu/bql/luu-danh-sach', ketoanOrAdmin, async (req, res) => {
    const t = await sequelize.transaction();
    try {
        const namHoc = await resolveDefaultNamHoc(req.body.nam_hoc);
        const nam = parseInt(req.body.nam, 10);
        const thang = parseInt(req.body.thang, 10);
        const members = Array.isArray(req.body.members) ? req.body.members : [];
        const applySubsequent = Boolean(req.body.ap_dung_cac_thang_sau);

        if (!nam || !thang) {
            await t.rollback();
            return res.status(400).json({ ok: false, error: 'Thiếu thông tin tháng/năm' });
        }
        const maxAllowedBql = await getReportMaxAllowedDate();
        if (!isMonthUnlockedForReport(nam, thang, maxAllowedBql.maxAllowedDate)) {
            await t.rollback();
            return res.status(400).json({
                ok: false,
                error: `Tháng ${String(thang).padStart(2, '0')}/${nam} chưa kết thúc, không thể lưu chi trả Ban Quản lý.`,
            });
        }

        await KeToanBqlThanhVien.destroy({
            where: { nam_hoc: namHoc, nam, thang },
            transaction: t,
        });

        const cleaned = members
            .filter((m) => m && String(m.ho_ten || '').trim())
            .map((m, idx) => ({
                nam_hoc: namHoc,
                nam,
                thang,
                stt: idx + 1,
                nhan_su_id: m.nhan_su_id || null,
                ho_ten: String(m.ho_ten).trim(),
                nhiem_vu: String(m.nhiem_vu || '').trim(),
                he_so: Math.max(0, parseFloat(m.he_so) || 0),
                dieu_chinh_lam_tron: Math.round(parseFloat(m.dieu_chinh_lam_tron) || 0),
                so_tai_khoan: String(m.so_tai_khoan || '').trim(),
                ghi_chu: String(m.ghi_chu || '').trim(),
                kich_hoat: m.kich_hoat !== false,
            }));

        if (cleaned.length > 0) {
            await KeToanBqlThanhVien.bulkCreate(cleaned, { transaction: t });
        }

        // Nếu Kế toán chọn áp dụng cấu trúc BQL này cho các tháng sau đã khởi tạo trong năm học
        if (applySubsequent) {
            const targetKey = toMonthSortKey(nam, thang);
            const allOthers = await KeToanBqlThanhVien.findAll({
                where: { nam_hoc: namHoc },
                attributes: ['nam', 'thang'],
                group: ['nam', 'thang'],
                raw: true,
                transaction: t,
            });
            for (const ym of allOthers) {
                if (toMonthSortKey(ym.nam, ym.thang) > targetKey) {
                    await KeToanBqlThanhVien.destroy({
                        where: { nam_hoc: namHoc, nam: ym.nam, thang: ym.thang },
                        transaction: t,
                    });
                    if (cleaned.length > 0) {
                        await KeToanBqlThanhVien.bulkCreate(
                            cleaned.map((c) => ({
                                ...c,
                                nam: ym.nam,
                                thang: ym.thang,
                                dieu_chinh_lam_tron: 0,
                                ghi_chu: '',
                            })),
                            { transaction: t }
                        );
                    }
                }
            }
        }

        await t.commit();
        await logDoanhThuAction(
            'CAP_NHAT_BQL_BAN_TRU',
            `Cập nhật danh sách & hệ số Ban Quản lý bán trú Tháng ${String(thang).padStart(2, '0')}/${nam}`,
            req
        );

        return res.json({ ok: true, message: 'Đã lưu danh sách Ban Quản lý thành công' });
    } catch (err) {
        await t.rollback();
        return res.status(500).json({ ok: false, error: err.message });
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. GET /api/ketoan/doanh-thu/gvcn (Sheet 3: Bảng chi GVCN theo HS cuối tháng)
// ─────────────────────────────────────────────────────────────────────────────
router.get('/doanh-thu/gvcn', ketoanOrAdmin, async (req, res) => {
    try {
        const namHoc = await resolveDefaultNamHoc(req.query.nam_hoc);
        const schoolMonths = buildSchoolYearMonths(namHoc);
        const reqThang = parseInt(req.query.thang, 10) || schoolMonths[0].thang;
        const reqNam =
            parseInt(req.query.nam, 10) ||
            schoolMonths.find((m) => m.thang === reqThang)?.nam ||
            schoolMonths[0].nam;

        const [cfg, allHs, bankLookup, maxAllowedInfo] = await Promise.all([
            ensureNamHocConfig(namHoc),
            HocSinh.findAll({
                attributes: ['id', 'lop', 'dang_hoc', 'ngay_vao', 'ngay_rut'],
                raw: true,
            }),
            buildTeacherBankLookup(),
            getReportMaxAllowedDate(),
        ]);

        if (!isMonthUnlockedForReport(reqNam, reqThang, maxAllowedInfo.maxAllowedDate)) {
            return res.status(400).json({
                ok: false,
                error: `Tháng ${String(reqThang).padStart(2, '0')}/${reqNam} chưa kết thúc (hiện chỉ cho phép chốt sĩ số cuối tháng đến tối đa ngày ${maxAllowedInfo.maxAllowedDate.split('-').reverse().join('/')}). Vui lòng chọn các tháng đã kết thúc.`,
            });
        }

        const sortedClasses = getAllSortedClasses(allHs);
        const gvcnRows = await ensureGvcnForMonth(namHoc, reqNam, reqThang, sortedClasses, bankLookup);
        const hsStats = computeEndOfMonthClassCounts(
            allHs,
            sortedClasses,
            reqNam,
            reqThang,
            maxAllowedInfo.todayVN
        );

        const calc = calculateGvcnPayouts(
            gvcnRows.map((r) => r.toJSON()),
            hsStats.classCountsMap,
            {
                phu_cap_gvcn_co_dinh: parseFloat(cfg.phu_cap_gvcn_co_dinh) || DEFAULT_PHU_CAP_GVCN_CO_DINH,
                phu_cap_gvcn_moi_hs: parseFloat(cfg.phu_cap_gvcn_moi_hs) || DEFAULT_PHU_CAP_GVCN_MOI_HS,
            }
        );

        const effectiveGvcnCheckEnd = getEffectiveMonthCheckEnd(reqNam, reqThang, maxAllowedInfo.maxAllowedDate);
        const chotCheck = await checkAttendanceFinalizedForRange(hsStats.first_day, effectiveGvcnCheckEnd);

        return res.json({
            ok: true,
            nam_hoc: namHoc,
            nam: reqNam,
            thang: reqThang,
            first_day: hsStats.first_day,
            last_day: hsStats.last_day,
            effective_date: hsStats.effective_date,
            is_future: hsStats.is_future,
            is_partial: hsStats.is_partial,
            max_allowed_date: maxAllowedInfo.maxAllowedDate,
            can_export: chotCheck.ok,
            export_block_reason: chotCheck.ok ? '' : chotCheck.error_message,
            ...calc,
            giao_vien_list: bankLookup.gvs,
        });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err.message });
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// 7. PUT /api/ketoan/doanh-thu/gvcn/luu-danh-sach (Lưu thông tin GVCN & STK)
// ─────────────────────────────────────────────────────────────────────────────
router.put('/doanh-thu/gvcn/luu-danh-sach', ketoanOrAdmin, async (req, res) => {
    const t = await sequelize.transaction();
    try {
        const namHoc = await resolveDefaultNamHoc(req.body.nam_hoc);
        const nam = parseInt(req.body.nam, 10);
        const thang = parseInt(req.body.thang, 10);
        const rows = Array.isArray(req.body.rows) ? req.body.rows : [];
        const applySubsequent = Boolean(req.body.ap_dung_cac_thang_sau);

        if (!nam || !thang) {
            await t.rollback();
            return res.status(400).json({ ok: false, error: 'Thiếu thông tin tháng/năm' });
        }
        const maxAllowedGvcn = await getReportMaxAllowedDate();
        if (!isMonthUnlockedForReport(nam, thang, maxAllowedGvcn.maxAllowedDate)) {
            await t.rollback();
            return res.status(400).json({
                ok: false,
                error: `Tháng ${String(thang).padStart(2, '0')}/${nam} chưa kết thúc, không thể lưu bảng chi GVCN.`,
            });
        }

        for (let i = 0; i < rows.length; i++) {
            const r = rows[i];
            const lop = String(r.lop || '').trim();
            if (!lop) continue;

            const payload = {
                stt: i + 1,
                ho_ten: String(r.ho_ten || '').trim(),
                nhan_su_id: r.nhan_su_id || null,
                so_tai_khoan: String(r.so_tai_khoan || '').trim(),
                phu_cap_co_dinh:
                    r.phu_cap_co_dinh !== null && r.phu_cap_co_dinh !== undefined && r.phu_cap_co_dinh !== ''
                        ? Math.max(0, parseFloat(r.phu_cap_co_dinh) || 0)
                        : null,
                so_hs_override: null,
                ghi_chu: String(r.ghi_chu || '').trim(),
                kich_hoat: r.kich_hoat !== false,
            };

            const [existing, created] = await KeToanGvcnLop.findOrCreate({
                where: { nam_hoc: namHoc, nam, thang, lop },
                defaults: { nam_hoc: namHoc, nam, thang, lop, ...payload },
                transaction: t,
            });
            if (!created) {
                await existing.update(payload, { transaction: t });
            }

            if (applySubsequent) {
                const targetKey = toMonthSortKey(nam, thang);
                const futureRows = await KeToanGvcnLop.findAll({
                    where: { nam_hoc: namHoc, lop },
                    transaction: t,
                });
                for (const fr of futureRows) {
                    if (toMonthSortKey(fr.nam, fr.thang) > targetKey) {
                        await fr.update(
                            {
                                ho_ten: payload.ho_ten,
                                nhan_su_id: payload.nhan_su_id,
                                so_tai_khoan: payload.so_tai_khoan,
                                phu_cap_co_dinh: payload.phu_cap_co_dinh,
                                kich_hoat: payload.kich_hoat,
                            },
                            { transaction: t }
                        );
                    }
                }
            }
        }

        await t.commit();
        await logDoanhThuAction(
            'CAP_NHAT_GVCN_BAN_TRU',
            `Cập nhật bảng GVCN quản lý bán trú Tháng ${String(thang).padStart(2, '0')}/${nam}`,
            req
        );

        return res.json({ ok: true, message: 'Đã lưu bảng chi GVCN thành công' });
    } catch (err) {
        await t.rollback();
        return res.status(500).json({ ok: false, error: err.message });
    }
});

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

function autoFitSheetColumns(sheet, headerRowIndex, dataStartRow, dataEndRow, colConfigs = []) {
    const widths = colConfigs.map((cfg, idx) => {
        const colNum = idx + 1;
        let maxValLen = 0;
        for (let r = dataStartRow; r <= dataEndRow; r += 1) {
            const cell = sheet.getCell(r, colNum);
            const raw = cell.value && typeof cell.value === 'object' ? cell.value.result : cell.value;
            if (raw === null || raw === undefined || raw === '') continue;
            const text =
                typeof raw === 'number'
                    ? Math.round(raw).toLocaleString('vi-VN')
                    : String(raw).trim();
            if (text.length > maxValLen) maxValLen = text.length;
        }
        const hdrText = String(sheet.getCell(headerRowIndex, colNum).value || '').trim();
        const longestWord = hdrText.split(/\s+/).reduce((mx, w) => Math.max(mx, w.length), 0);
        const hdrIdeal = cfg.singleLineHeader
            ? hdrText.length + 3
            : Math.max(longestWord + 3, Math.ceil(hdrText.length / 2.6) + 2);
        const valIdeal = maxValLen > 0 ? maxValLen + 3.2 : cfg.min;
        const w = Math.min(cfg.max, Math.max(cfg.min, valIdeal, Math.min(cfg.max, hdrIdeal)));
        sheet.getColumn(colNum).width = w;
        return w;
    });
    let maxLines = 2;
    widths.forEach((w, idx) => {
        const hdrText = String(sheet.getCell(headerRowIndex, idx + 1).value || '').trim();
        const lines = Math.ceil(hdrText.length / Math.max(6, (w - 2) * 0.88));
        if (lines > maxLines) maxLines = lines;
    });
    sheet.getRow(headerRowIndex).height = Math.max(32, Math.min(64, maxLines * 15 + 10));
}

async function sendFormattedWorkbook(res, workbook, filename) {
    workbook.eachSheet((ws) => {
        ws.eachRow({ includeEmpty: false }, (row) => {
            row.eachCell({ includeEmpty: false }, (cell) => {
                cell.font = { ...(cell.font || {}), name: 'Times New Roman' };
                if (cell.numFmt === '#,##0') {
                    const rawVal = cell.value && typeof cell.value === 'object' ? cell.value.result : cell.value;
                    cell.numFmt = vnMoneyNumFmt(rawVal);
                }
            });
        });
    });
    const safeAscii = filename
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/đ/g, 'd')
        .replace(/Đ/g, 'D')
        .replace(/[^a-zA-Z0-9_.\- ]/g, '_');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader(
        'Content-Disposition',
        `attachment; filename="${safeAscii}"; filename*=UTF-8''${encodeURIComponent(filename)}`
    );
    await workbook.xlsx.write(res);
    res.end();
}

// ─────────────────────────────────────────────────────────────────────────────
// 8. POST /api/ketoan/doanh-thu/gvcn/xuat-excel (Xuất Excel chuẩn định dạng GVCN)
// ─────────────────────────────────────────────────────────────────────────────
router.post('/doanh-thu/gvcn/xuat-excel', ketoanOrAdmin, async (req, res) => {
    try {
        const nam = parseInt(req.body.nam, 10) || new Date().getFullYear();
        const thang = parseInt(req.body.thang, 10) || (new Date().getMonth() + 1);
        const mStr = String(thang).padStart(2, '0');
        const donGiaHs = Math.round(Number(req.body.don_gia_hs) || DEFAULT_PHU_CAP_GVCN_MOI_HS);
        const rawRows = Array.isArray(req.body.rows) ? req.body.rows : [];

        const cauHinh = await CauHinhHeThong.findOne({ raw: true }).catch(() => null);
        const schoolInfo = resolveSchoolInfoForDate(cauHinh, `${nam}-${mStr}-01`);
        const now = new Date();
        const dd = String(now.getDate()).padStart(2, '0');
        const mm = String(now.getMonth() + 1).padStart(2, '0');
        const yyyy = now.getFullYear();

        const workbook = new ExcelJS.Workbook();
        workbook.creator = schoolInfo.ten_truong || 'Trường THCS và THPT Lê Thị Hồng Gấm';
        const sheet = workbook.addWorksheet(`Chi_GVCN_T${mStr}-${nam}`, {
            pageSetup: {
                paperSize: 9,
                orientation: 'landscape',
                fitToPage: true,
                fitToWidth: 1,
                fitToHeight: 0,
                margins: { left: 0.4, right: 0.35, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 },
            },
        });

        // Header trường & quốc hiệu (9 cột A..I)
        sheet.mergeCells('A1:D1');
        sheet.getCell('A1').value = schoolInfo.so_gd || 'SỞ GIÁO DỤC VÀ ĐÀO TẠO TP. HỒ CHÍ MINH';
        sheet.getCell('A1').font = { size: 11 };
        sheet.getCell('A1').alignment = { horizontal: 'center', vertical: 'middle' };

        sheet.mergeCells('E1:I1');
        sheet.getCell('E1').value = 'CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM';
        sheet.getCell('E1').font = { bold: true, size: 11 };
        sheet.getCell('E1').alignment = { horizontal: 'center', vertical: 'middle' };

        sheet.mergeCells('A2:D2');
        sheet.getCell('A2').value = schoolInfo.ten_truong_upper || 'TRƯỜNG THCS VÀ THPT LÊ THỊ HỒNG GẤM';
        sheet.getCell('A2').font = { bold: true, size: 11 };
        sheet.getCell('A2').alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };

        sheet.mergeCells('E2:I2');
        sheet.getCell('E2').value = 'Độc lập - Tự do - Hạnh phúc';
        sheet.getCell('E2').font = { bold: true, underline: true, size: 11 };
        sheet.getCell('E2').alignment = { horizontal: 'center', vertical: 'middle' };

        sheet.mergeCells('A4:I4');
        sheet.getCell('A4').value = `BẢNG CHI GVCN CÔNG TÁC QUẢN LÝ HỌC SINH BÁN TRÚ THÁNG ${mStr}/${nam}`;
        sheet.getCell('A4').font = { bold: true, size: 13 };
        sheet.getCell('A4').alignment = { horizontal: 'center', vertical: 'middle' };
        sheet.getRow(4).height = 26;

        const headerRowIdx = 6;
        sheet.getRow(headerRowIdx).values = [
            'STT',
            'HỌ VÀ TÊN',
            'GVCN',
            'SL HS THAM GIA BÁN TRÚ',
            `CHI THEO SL HS BÁN TRÚ (${donGiaHs.toLocaleString('vi-VN')}Đ/HS/THÁNG)`,
            'GVCN',
            'SỐ TIỀN LÃNH',
            'SỐ TÀI KHOẢN NGƯỜI THỤ HƯỞNG',
            'GHI CHÚ',
        ];
        sheet.getRow(headerRowIdx).height = 54;
        for (let c = 1; c <= 9; c += 1) {
            const cell = sheet.getCell(headerRowIdx, c);
            cell.font = { bold: true, size: 11, color: { argb: 'FF000000' } };
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2EFDA' } };
            cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
            cell.border = {
                top: { style: 'thin' },
                left: { style: 'thin' },
                bottom: { style: 'thin' },
                right: { style: 'thin' },
            };
        }

        const startDataRow = 7;
        let tongHs = 0;
        let tongGvcn = 0;
        let tongTheoHs = 0;
        let tongLanh = 0;

        rawRows.forEach((r, idx) => {
            const rn = startDataRow + idx;
            const soHs = Math.max(0, Math.round(Number(r.so_hs) || 0));
            const tienGvcn = Math.round(Number(r.tien_gvcn) || 0);
            const tienTheoHs = Math.round(soHs * donGiaHs);
            const soTienLanh = tienGvcn + tienTheoHs;

            tongHs += soHs;
            tongGvcn += tienGvcn;
            tongTheoHs += tienTheoHs;
            tongLanh += soTienLanh;

            sheet.getRow(rn).height = 21;
            sheet.getRow(rn).values = [
                r.stt || idx + 1,
                String(r.ho_ten || '').trim(),
                String(r.lop || '').trim(),
                soHs,
                { formula: `D${rn}*${donGiaHs}`, result: tienTheoHs },
                tienGvcn,
                { formula: `E${rn}+F${rn}`, result: soTienLanh },
                String(r.so_tai_khoan || '').trim(),
                String(r.ghi_chu || '').trim(),
            ];

            for (let c = 1; c <= 9; c += 1) {
                const cell = sheet.getCell(rn, c);
                cell.font = { size: 11, bold: c === 7 };
                cell.border = {
                    top: { style: 'thin' },
                    left: { style: 'thin' },
                    bottom: { style: 'thin' },
                    right: { style: 'thin' },
                };
                if (c === 1 || c === 3 || c === 8) {
                    cell.alignment = { horizontal: 'center', vertical: 'middle' };
                } else if (c === 2 || c === 9) {
                    cell.alignment = { horizontal: 'left', vertical: 'middle', wrapText: c === 9 };
                } else {
                    cell.alignment = { horizontal: 'right', vertical: 'middle' };
                    cell.numFmt = '#,##0';
                }
                if (c === 8) cell.numFmt = '@';
            }
        });

        const totalRow = startDataRow + rawRows.length;
        const lastDataRow = Math.max(startDataRow, totalRow - 1);
        sheet.getRow(totalRow).height = 24;
        sheet.mergeCells(totalRow, 1, totalRow, 3);
        sheet.getCell(totalRow, 1).value = 'TỔNG CỘNG';
        sheet.getCell(totalRow, 4).value = rawRows.length
            ? { formula: `SUM(D${startDataRow}:D${lastDataRow})`, result: tongHs }
            : 0;
        sheet.getCell(totalRow, 5).value = rawRows.length
            ? { formula: `SUM(E${startDataRow}:E${lastDataRow})`, result: tongTheoHs }
            : 0;
        sheet.getCell(totalRow, 6).value = rawRows.length
            ? { formula: `SUM(F${startDataRow}:F${lastDataRow})`, result: tongGvcn }
            : 0;
        sheet.getCell(totalRow, 7).value = rawRows.length
            ? { formula: `SUM(G${startDataRow}:G${lastDataRow})`, result: tongLanh }
            : 0;
        sheet.getCell(totalRow, 8).value = '';
        sheet.getCell(totalRow, 9).value = '';

        for (let c = 1; c <= 9; c += 1) {
            const cell = sheet.getCell(totalRow, c);
            cell.font = { bold: true, size: 11, color: { argb: 'FF000000' } };
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
            cell.border = {
                top: { style: 'thin' },
                left: { style: 'thin' },
                bottom: { style: 'double' },
                right: { style: 'thin' },
            };
            if (c <= 3 || c === 8) {
                cell.alignment = { horizontal: 'center', vertical: 'middle' };
            } else if (c === 4 || c === 5 || c === 6 || c === 7) {
                cell.alignment = { horizontal: 'right', vertical: 'middle' };
                cell.numFmt = '#,##0';
            } else {
                cell.alignment = { horizontal: 'left', vertical: 'middle' };
            }
        }

        const wordsRow = totalRow + 1;
        sheet.getRow(wordsRow).height = 24;
        sheet.mergeCells(wordsRow, 1, wordsRow, 9);
        sheet.getCell(wordsRow, 1).value = `Số tiền bằng chữ: ${numberToVietnameseWords(tongLanh)}`;
        sheet.getCell(wordsRow, 1).font = { bold: true, italic: true, size: 11 };
        sheet.getCell(wordsRow, 1).alignment = { horizontal: 'left', vertical: 'middle' };

        const sigDateRow = wordsRow + 2;
        sheet.mergeCells(sigDateRow, 6, sigDateRow, 9);
        sheet.getCell(sigDateRow, 6).value = `TP. Hồ Chí Minh, ngày ${dd} tháng ${mm} năm ${yyyy}`;
        sheet.getCell(sigDateRow, 6).font = { italic: true, size: 11 };
        sheet.getCell(sigDateRow, 6).alignment = { horizontal: 'center', vertical: 'middle' };

        const sigRoleRow = sigDateRow + 1;
        sheet.mergeCells(sigRoleRow, 1, sigRoleRow, 4);
        sheet.getCell(sigRoleRow, 1).value = 'PHỤ TRÁCH KẾ TOÁN';
        sheet.getCell(sigRoleRow, 1).font = { bold: true, size: 11 };
        sheet.getCell(sigRoleRow, 1).alignment = { horizontal: 'center', vertical: 'middle' };

        sheet.mergeCells(sigRoleRow, 6, sigRoleRow, 9);
        sheet.getCell(sigRoleRow, 6).value = schoolInfo.chuc_vu_ky_upper || 'PHÓ HIỆU TRƯỞNG';
        sheet.getCell(sigRoleRow, 6).font = { bold: true, size: 11 };
        sheet.getCell(sigRoleRow, 6).alignment = { horizontal: 'center', vertical: 'middle' };

        const sigNameRow = sigRoleRow + 4;
        sheet.mergeCells(sigNameRow, 1, sigNameRow, 4);
        sheet.getCell(sigNameRow, 1).value = 'Trần Thị Hồng Cẩm';
        sheet.getCell(sigNameRow, 1).font = { bold: true, size: 11 };
        sheet.getCell(sigNameRow, 1).alignment = { horizontal: 'center', vertical: 'middle' };

        sheet.mergeCells(sigNameRow, 6, sigNameRow, 9);
        sheet.getCell(sigNameRow, 6).value = schoolInfo.nguoi_ky || '';
        sheet.getCell(sigNameRow, 6).font = { bold: true, size: 11 };
        sheet.getCell(sigNameRow, 6).alignment = { horizontal: 'center', vertical: 'middle' };

        autoFitSheetColumns(sheet, headerRowIdx, startDataRow, totalRow, [
            { min: 5.5, max: 7, singleLineHeader: true },
            { min: 20, max: 30, singleLineHeader: true },
            { min: 7.5, max: 10, singleLineHeader: true },
            { min: 11, max: 15 },
            { min: 16, max: 22 },
            { min: 13, max: 16 },
            { min: 13, max: 17 },
            { min: 15, max: 20 },
            { min: 11, max: 22 },
        ]);
        sheet.pageSetup.printArea = `A1:I${sigNameRow}`;

        return sendFormattedWorkbook(
            res,
            workbook,
            `Bang_Chi_GVCN_Cong_Tac_Quan_Ly_Hoc_Sinh_Ban_Tru_Thang_${mStr}-${nam}.xlsx`
        );
    } catch (err) {
        return res.status(500).json({ ok: false, error: err.message });
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// 9. POST /api/ketoan/doanh-thu/bql/xuat-excel (Xuất Excel chuẩn định dạng BQL 35%)
// ─────────────────────────────────────────────────────────────────────────────
router.post('/doanh-thu/bql/xuat-excel', ketoanOrAdmin, async (req, res) => {
    try {
        const nam = parseInt(req.body.nam, 10) || new Date().getFullYear();
        const thang = parseInt(req.body.thang, 10) || (new Date().getMonth() + 1);
        const mStr = String(thang).padStart(2, '0');
        const doanhThu = Math.round(Number(req.body.doanh_thu) || 0);
        const tyLeThue = req.body.ty_le_thue !== undefined ? Number(req.body.ty_le_thue) : DEFAULT_TY_LE_THUE;
        const tyLeQlbt = Number(req.body.ty_le_qlbt) || DEFAULT_TY_LE_QLBT;
        const tyLeDvpv = Math.round((100 - tyLeQlbt) * 100) / 100;
        const thue2 = Math.round((doanhThu * tyLeThue) / 100);
        const tienSauThue = Math.max(0, doanhThu - thue2);
        const daChiDvbt = Math.max(0, Math.round(Number(req.body.da_chi_dvbt) || 0));
        const quyQlbt = Math.max(0, tienSauThue - daChiDvbt);
        const rawMembers = Array.isArray(req.body.members) ? req.body.members : [];
        const activeMembers = rawMembers.filter((m) => m && m.kich_hoat !== false && String(m.ho_ten || '').trim());

        const cauHinh = await CauHinhHeThong.findOne({ raw: true }).catch(() => null);
        const schoolInfo = resolveSchoolInfoForDate(cauHinh, `${nam}-${mStr}-01`);
        const now = new Date();
        const dd = String(now.getDate()).padStart(2, '0');
        const mm = String(now.getMonth() + 1).padStart(2, '0');
        const yyyy = now.getFullYear();

        const workbook = new ExcelJS.Workbook();
        workbook.creator = schoolInfo.ten_truong || 'Trường THCS và THPT Lê Thị Hồng Gấm';
        const sheet = workbook.addWorksheet(`BQL_T${mStr}-${nam}`, {
            pageSetup: {
                paperSize: 9,
                orientation: 'landscape',
                fitToPage: true,
                fitToWidth: 1,
                fitToHeight: 1,
                margins: { left: 0.45, right: 0.4, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 },
            },
        });

        // Header trường & quốc hiệu (7 cột A..G)
        sheet.mergeCells('A1:C1');
        sheet.getCell('A1').value = schoolInfo.so_gd || 'SỞ GIÁO DỤC VÀ ĐÀO TẠO TP. HỒ CHÍ MINH';
        sheet.getCell('A1').font = { size: 11 };
        sheet.getCell('A1').alignment = { horizontal: 'center', vertical: 'middle' };

        sheet.mergeCells('D1:G1');
        sheet.getCell('D1').value = 'CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM';
        sheet.getCell('D1').font = { bold: true, size: 11 };
        sheet.getCell('D1').alignment = { horizontal: 'center', vertical: 'middle' };

        sheet.mergeCells('A2:C2');
        sheet.getCell('A2').value = schoolInfo.ten_truong_upper || 'TRƯỜNG THCS VÀ THPT LÊ THỊ HỒNG GẤM';
        sheet.getCell('A2').font = { bold: true, size: 11 };
        sheet.getCell('A2').alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };

        sheet.mergeCells('D2:G2');
        sheet.getCell('D2').value = 'Độc lập - Tự do - Hạnh phúc';
        sheet.getCell('D2').font = { bold: true, underline: true, size: 11 };
        sheet.getCell('D2').alignment = { horizontal: 'center', vertical: 'middle' };

        sheet.mergeCells('A4:G4');
        sheet.getCell('A4').value = `CHI HỖ TRỢ BAN QUẢN LÝ PHỤC VỤ BÁN TRÚ - THÁNG ${mStr}/${nam}`;
        sheet.getCell('A4').font = { bold: true, size: 13 };
        sheet.getCell('A4').alignment = { horizontal: 'center', vertical: 'middle' };
        sheet.getRow(4).height = 26;

        const firstRow = 13;
        const lastRow = Math.max(firstRow, firstRow + activeMembers.length - 1);
        const tongHeSo = activeMembers.reduce((s, m) => s + (Number(m.he_so) || 0), 0);
        const donGiaBinhQuan = tongHeSo > 0 ? Math.round(quyQlbt / tongHeSo) : 0;

        // Khối tham số công thức (dòng 6..10)
        const summaryMeta = [
            { r: 6, lblL: `Doanh thu thực thu tháng ${mStr}/${nam}:`, valL: doanhThu, lblR: 'Tổng hệ số:', valR: activeMembers.length ? { formula: `SUM(D${firstRow}:D${lastRow})`, result: tongHeSo } : 0, fmtR: '#,##0.0' },
            { r: 7, lblL: `Thuế ${tyLeThue}%:`, valL: { formula: `ROUND(C6*${tyLeThue / 100},0)`, result: thue2 }, lblR: 'Đơn giá bình quân:', valR: { formula: 'IF(F6>0,ROUND(C10/F6,0),0)', result: donGiaBinhQuan }, fmtR: '#,##0' },
            { r: 8, lblL: 'Doanh số tính thu nhập (quy đổi 100%):', valL: { formula: 'C6-C7', result: tienSauThue }, lblR: '', valR: '', fmtR: '' },
            { r: 9, lblL: `DVPVBT (${tyLeDvpv}%) đã chi:`, valL: daChiDvbt, lblR: '', valR: '', fmtR: '' },
            { r: 10, lblL: 'Quỹ chi Ban Quản lý (Còn lại):', valL: { formula: 'MAX(0,C8-C9)', result: quyQlbt }, lblR: '', valR: '', fmtR: '' },
        ];
        summaryMeta.forEach((item) => {
            sheet.getRow(item.r).height = 20;
            sheet.mergeCells(item.r, 1, item.r, 2);
            sheet.getCell(item.r, 1).value = item.lblL;
            sheet.getCell(item.r, 1).font = { bold: item.r === 10, size: 11 };
            sheet.getCell(item.r, 1).alignment = { horizontal: 'left', vertical: 'middle' };

            const cVal = sheet.getCell(item.r, 3);
            cVal.value = item.valL;
            cVal.numFmt = '#,##0';
            cVal.font = { bold: true, size: 11, color: { argb: item.r === 10 ? 'FF065F46' : 'FF000000' } };
            cVal.alignment = { horizontal: 'right', vertical: 'middle' };

            if (item.lblR) {
                sheet.getCell(item.r, 5).value = item.lblR;
                sheet.getCell(item.r, 5).font = { bold: true, size: 11 };
                sheet.getCell(item.r, 5).alignment = { horizontal: 'right', vertical: 'middle' };

                const rVal = sheet.getCell(item.r, 6);
                rVal.value = item.valR;
                rVal.numFmt = item.fmtR;
                rVal.font = { bold: true, size: 11, color: { argb: 'FF1D4ED8' } };
                rVal.alignment = { horizontal: 'right', vertical: 'middle' };
            }
        });

        const headerRowIdx = 12;
        sheet.getRow(headerRowIdx).values = [
            'STT',
            'HỌ VÀ TÊN',
            'NHIỆM VỤ',
            'HỆ SỐ',
            'SỐ TIỀN (VNĐ)',
            'SỐ TÀI KHOẢN',
            'GHI CHÚ',
        ];
        sheet.getRow(headerRowIdx).height = 34;
        for (let c = 1; c <= 7; c += 1) {
            const cell = sheet.getCell(headerRowIdx, c);
            cell.font = { bold: true, size: 11, color: { argb: 'FF000000' } };
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2EFDA' } };
            cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
            cell.border = {
                top: { style: 'thin' },
                left: { style: 'thin' },
                bottom: { style: 'thin' },
                right: { style: 'thin' },
            };
        }

        let tongTienChi = 0;
        activeMembers.forEach((m, idx) => {
            const rn = firstRow + idx;
            const hs = Number(m.he_so) || 0;
            const soTien = Math.round(Number(m.so_tien) || 0);
            tongTienChi += soTien;

            const formula =
                idx === 0 && activeMembers.length > 1
                    ? `IF($C$10>0,$C$10-SUM(E${firstRow + 1}:E${lastRow}),0)`
                    : `IF($F$6>0,ROUND($C$10*D${rn}/$F$6,0),0)`;

            sheet.getRow(rn).height = 22;
            sheet.getRow(rn).values = [
                idx + 1,
                String(m.ho_ten || '').trim(),
                String(m.nhiem_vu || '').trim(),
                hs,
                { formula, result: soTien },
                String(m.so_tai_khoan || '').trim(),
                String(m.ghi_chu || '').trim(),
            ];

            for (let c = 1; c <= 7; c += 1) {
                const cell = sheet.getCell(rn, c);
                cell.font = { size: 11, bold: c === 2 || c === 5 };
                cell.border = {
                    top: { style: 'thin' },
                    left: { style: 'thin' },
                    bottom: { style: 'thin' },
                    right: { style: 'thin' },
                };
                if (c === 1 || c === 3 || c === 4 || c === 6) {
                    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: c === 3 };
                } else if (c === 5) {
                    cell.alignment = { horizontal: 'right', vertical: 'middle' };
                    cell.numFmt = '#,##0';
                } else {
                    cell.alignment = { horizontal: 'left', vertical: 'middle', wrapText: c === 7 };
                }
                if (c === 4) cell.numFmt = '#,##0.0';
                if (c === 6) cell.numFmt = '@';
            }
        });

        const sumRow = firstRow + activeMembers.length;
        sheet.getRow(sumRow).height = 24;
        sheet.mergeCells(sumRow, 1, sumRow, 3);
        sheet.getCell(sumRow, 1).value = 'Cộng';
        sheet.getCell(sumRow, 4).value = activeMembers.length
            ? { formula: `SUM(D${firstRow}:D${lastRow})`, result: tongHeSo }
            : 0;
        sheet.getCell(sumRow, 5).value = activeMembers.length
            ? { formula: `SUM(E${firstRow}:E${lastRow})`, result: tongTienChi }
            : 0;
        sheet.getCell(sumRow, 6).value = '';
        sheet.getCell(sumRow, 7).value = '';

        for (let c = 1; c <= 7; c += 1) {
            const cell = sheet.getCell(sumRow, c);
            cell.font = { bold: true, size: 11, color: { argb: 'FF000000' } };
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
            cell.border = {
                top: { style: 'thin' },
                left: { style: 'thin' },
                bottom: { style: 'double' },
                right: { style: 'thin' },
            };
            if (c <= 3 || c === 4 || c === 6) {
                cell.alignment = { horizontal: 'center', vertical: 'middle' };
            } else if (c === 5) {
                cell.alignment = { horizontal: 'right', vertical: 'middle' };
                cell.numFmt = '#,##0';
            } else {
                cell.alignment = { horizontal: 'left', vertical: 'middle' };
            }
            if (c === 4) cell.numFmt = '#,##0.0';
        }

        const wordsRow = sumRow + 1;
        sheet.getRow(wordsRow).height = 24;
        sheet.mergeCells(wordsRow, 1, wordsRow, 7);
        sheet.getCell(wordsRow, 1).value = `Số tiền bằng chữ: ${numberToVietnameseWords(tongTienChi)}`;
        sheet.getCell(wordsRow, 1).font = { bold: true, italic: true, size: 11 };
        sheet.getCell(wordsRow, 1).alignment = { horizontal: 'left', vertical: 'middle' };

        const sigDateRow = wordsRow + 2;
        sheet.mergeCells(sigDateRow, 5, sigDateRow, 7);
        sheet.getCell(sigDateRow, 5).value = `TP. Hồ Chí Minh, ngày ${dd} tháng ${mm} năm ${yyyy}`;
        sheet.getCell(sigDateRow, 5).font = { italic: true, size: 11 };
        sheet.getCell(sigDateRow, 5).alignment = { horizontal: 'center', vertical: 'middle' };

        const sigRoleRow = sigDateRow + 1;
        sheet.mergeCells(sigRoleRow, 1, sigRoleRow, 3);
        sheet.getCell(sigRoleRow, 1).value = 'PHỤ TRÁCH KẾ TOÁN';
        sheet.getCell(sigRoleRow, 1).font = { bold: true, size: 11 };
        sheet.getCell(sigRoleRow, 1).alignment = { horizontal: 'center', vertical: 'middle' };

        sheet.mergeCells(sigRoleRow, 5, sigRoleRow, 7);
        sheet.getCell(sigRoleRow, 5).value = schoolInfo.chuc_vu_ky_upper || 'PHÓ HIỆU TRƯỞNG';
        sheet.getCell(sigRoleRow, 5).font = { bold: true, size: 11 };
        sheet.getCell(sigRoleRow, 5).alignment = { horizontal: 'center', vertical: 'middle' };

        const sigNameRow = sigRoleRow + 4;
        sheet.mergeCells(sigNameRow, 1, sigNameRow, 3);
        sheet.getCell(sigNameRow, 1).value = 'Trần Thị Hồng Cẩm';
        sheet.getCell(sigNameRow, 1).font = { bold: true, size: 11 };
        sheet.getCell(sigNameRow, 1).alignment = { horizontal: 'center', vertical: 'middle' };

        sheet.mergeCells(sigNameRow, 5, sigNameRow, 7);
        sheet.getCell(sigNameRow, 5).value = schoolInfo.nguoi_ky || '';
        sheet.getCell(sigNameRow, 5).font = { bold: true, size: 11 };
        sheet.getCell(sigNameRow, 5).alignment = { horizontal: 'center', vertical: 'middle' };

        autoFitSheetColumns(sheet, headerRowIdx, firstRow, sumRow, [
            { min: 5.5, max: 7, singleLineHeader: true },
            { min: 28, max: 34, singleLineHeader: true },
            { min: 16, max: 28, singleLineHeader: true },
            { min: 9, max: 11, singleLineHeader: true },
            { min: 14, max: 18 },
            { min: 15, max: 20 },
            { min: 11, max: 22 },
        ]);
        sheet.pageSetup.printArea = `A1:G${sigNameRow}`;

        return sendFormattedWorkbook(
            res,
            workbook,
            `Chi_Ho_Tro_Ban_Quan_Ly_Phuc_Vu_Ban_Tru_Thang_${mStr}-${nam}.xlsx`
        );
    } catch (err) {
        return res.status(500).json({ ok: false, error: err.message });
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// 10. POST /api/ketoan/doanh-thu/tong-hop/xuat-excel (Xuất Excel chuẩn Doanh thu & Cân đối)
// ─────────────────────────────────────────────────────────────────────────────
router.post('/doanh-thu/tong-hop/xuat-excel', ketoanOrAdmin, async (req, res) => {
    try {
        const namHoc = String(req.body.nam_hoc || '').trim() || (await resolveDefaultNamHoc());
        const cfg = req.body.cfg || {};
        const rows = Array.isArray(req.body.rows) ? req.body.rows : [];
        const totals = req.body.totals || {};

        const donGia = Math.round(Number(cfg.don_gia_ban_tru) || DEFAULT_DON_GIA_BAN_TRU);
        const tyLeThue = cfg.ty_le_thue !== undefined ? Number(cfg.ty_le_thue) : DEFAULT_TY_LE_THUE;
        const tyLeQlbt = Number(cfg.ty_le_qlbt) || DEFAULT_TY_LE_QLBT;
        const tyLeDvpv = Math.round((100 - tyLeQlbt) * 100) / 100;
        const taxRate = tyLeThue / 100;
        const qlRate = tyLeQlbt / 100;

        const cauHinh = await CauHinhHeThong.findOne({ raw: true }).catch(() => null);
        const schoolInfo = resolveSchoolInfoForDate(cauHinh, null);
        const now = new Date();
        const dd = String(now.getDate()).padStart(2, '0');
        const mm = String(now.getMonth() + 1).padStart(2, '0');
        const yyyy = now.getFullYear();

        const workbook = new ExcelJS.Workbook();
        workbook.creator = schoolInfo.ten_truong || 'Trường THCS và THPT Lê Thị Hồng Gấm';
        const sheet = workbook.addWorksheet('Doanh_Thu_Can_Doi', {
            pageSetup: {
                paperSize: 9,
                orientation: 'landscape',
                fitToPage: true,
                fitToWidth: 1,
                fitToHeight: 1,
                margins: { left: 0.3, right: 0.3, top: 0.45, bottom: 0.45, header: 0.2, footer: 0.2 },
            },
        });

        // Header trường & quốc hiệu (14 cột A..N)
        sheet.mergeCells('A1:F1');
        sheet.getCell('A1').value = schoolInfo.so_gd || 'SỞ GIÁO DỤC VÀ ĐÀO TẠO TP. HỒ CHÍ MINH';
        sheet.getCell('A1').font = { size: 11 };
        sheet.getCell('A1').alignment = { horizontal: 'center', vertical: 'middle' };

        sheet.mergeCells('G1:N1');
        sheet.getCell('G1').value = 'CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM';
        sheet.getCell('G1').font = { bold: true, size: 11 };
        sheet.getCell('G1').alignment = { horizontal: 'center', vertical: 'middle' };

        sheet.mergeCells('A2:F2');
        sheet.getCell('A2').value = schoolInfo.ten_truong_upper || 'TRƯỜNG THCS VÀ THPT LÊ THỊ HỒNG GẤM';
        sheet.getCell('A2').font = { bold: true, size: 11 };
        sheet.getCell('A2').alignment = { horizontal: 'center', vertical: 'middle' };

        sheet.mergeCells('G2:N2');
        sheet.getCell('G2').value = 'Độc lập - Tự do - Hạnh phúc';
        sheet.getCell('G2').font = { bold: true, underline: true, size: 11 };
        sheet.getCell('G2').alignment = { horizontal: 'center', vertical: 'middle' };

        sheet.mergeCells('A4:N4');
        sheet.getCell('A4').value = `BẢNG TỔNG HỢP DOANH THU VÀ CÂN ĐỐI CHI PHỤC VỤ BÁN TRÚ - NĂM HỌC ${namHoc}`;
        sheet.getCell('A4').font = { bold: true, size: 13 };
        sheet.getCell('A4').alignment = { horizontal: 'center', vertical: 'middle' };
        sheet.getRow(4).height = 24;

        sheet.mergeCells('A5:N5');
        sheet.getCell('A5').value = `Mức thu bán trú: ${donGia.toLocaleString('vi-VN')} đ/HS/tháng`;
        sheet.getCell('A5').font = { italic: true, size: 11 };
        sheet.getCell('A5').alignment = { horizontal: 'center', vertical: 'middle' };

        // 2-row merged header (rows 7 & 8)
        sheet.getRow(7).values = [
            'Tháng',
            'SL HS tham gia bán trú',
            'Dự kiến HS',
            'DK DOANH THU',
            `THUẾ ${tyLeThue}%`,
            'Doanh số tính thu nhập (quy đổi 100%)',
            `QLBT (${tyLeQlbt}%)`,
            `DVPVBT (${tyLeDvpv}%)`,
            `CHI DVPVBT (${tyLeDvpv}%)`,
            '',
            '',
            'Cộng chi',
            'CÒN LẠI',
            'Ghi chú',
        ];
        sheet.getRow(8).values = [
            '',
            '',
            '',
            '',
            '',
            '',
            '',
            '',
            'Chi BP trực tiếp',
            'Chi GVCN',
            'CHI KHÁC (TVBT, VSBT)',
            '',
            '',
            '',
        ];
        ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'L', 'M', 'N'].forEach((col) => {
            sheet.mergeCells(`${col}7:${col}8`);
        });
        sheet.mergeCells('I7:K7');

        for (let r = 7; r <= 8; r += 1) {
            sheet.getRow(r).height = r === 7 ? 32 : 38;
            for (let c = 1; c <= 14; c += 1) {
                const cell = sheet.getCell(r, c);
                cell.font = { bold: true, size: 10, color: { argb: 'FF000000' } };
                let bg = 'FFE2EFDA';
                if (c === 7) bg = 'FFDBEAFE';
                else if (c >= 8 && c <= 11) bg = 'FFFEF9C3';
                else if (c === 13) bg = 'FFD1FAE5';
                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bg } };
                cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
                cell.border = {
                    top: { style: 'thin' },
                    left: { style: 'thin' },
                    bottom: { style: 'thin' },
                    right: { style: 'thin' },
                };
            }
        }

        // Row 9: TỒN ĐẦU
        const tonDauRow = 9;
        sheet.getRow(tonDauRow).height = 21;
        sheet.getRow(tonDauRow).values = [
            'TỒN ĐẦU',
            '',
            '',
            '',
            '',
            '',
            '',
            '',
            '',
            '',
            '',
            '',
            Math.round(Number(totals.ton_dau) || 0),
            '',
        ];
        for (let c = 1; c <= 14; c += 1) {
            const cell = sheet.getCell(tonDauRow, c);
            cell.font = { bold: true, size: 10 };
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
            cell.border = {
                top: { style: 'thin' },
                left: { style: 'thin' },
                bottom: { style: 'thin' },
                right: { style: 'thin' },
            };
            if (c === 1) cell.alignment = { horizontal: 'left', vertical: 'middle' };
            else if (c === 13) {
                cell.alignment = { horizontal: 'right', vertical: 'middle' };
                cell.numFmt = '#,##0';
            } else cell.alignment = { horizontal: 'center', vertical: 'middle' };
        }

        const firstDataRow = 10;
        const lastDataRow = Math.max(firstDataRow, firstDataRow + rows.length - 1);

        rows.forEach((r, i) => {
            const rn = firstDataRow + i;
            sheet.getRow(rn).height = 21;
            sheet.getRow(rn).values = [
                r.short_label || '',
                Math.round(Number(r.so_hs_cuoi_thang) || 0),
                Math.round(Number(r.so_hs_thuc_thu) || 0),
                { formula: `C${rn}*${donGia}`, result: Math.round(Number(r.tien_thu_thuc_te) || 0) },
                { formula: `ROUND(D${rn}*${taxRate},0)`, result: Math.round(Number(r.thue_2) || 0) },
                { formula: `D${rn}-E${rn}`, result: Math.round(Number(r.tien_sau_thue) || 0) },
                { formula: `IF(OR(C${rn}>0,L${rn}>0),MAX(0,F${rn}-L${rn}),0)`, result: Math.round(Number(r.qlbt_35) || 0) },
                { formula: `ROUND(F${rn}*${tyLeDvpv / 100},0)`, result: Math.round(Number(r.dvpvbt_65) || 0) },
                Math.round(Number(r.chi_bp_truc_tiep) || 0),
                Math.round(Number(r.chi_gvcn) || 0),
                Math.round(Number(r.chi_khac) || 0),
                { formula: `I${rn}+J${rn}+K${rn}`, result: Math.round(Number(r.cong_chi) || 0) },
                { formula: `IF(OR(C${rn}>0,L${rn}>0),F${rn}-G${rn}-L${rn},0)`, result: Math.round(Number(r.con_lai) || 0) },
                String(r.ghi_chu || '').trim(),
            ];

            for (let c = 1; c <= 14; c += 1) {
                const cell = sheet.getCell(rn, c);
                cell.font = { size: 10, bold: c === 1 || c === 12 || c === 13 };
                cell.border = {
                    top: { style: 'thin' },
                    left: { style: 'thin' },
                    bottom: { style: 'thin' },
                    right: { style: 'thin' },
                };
                if (c === 1) cell.alignment = { horizontal: 'center', vertical: 'middle' };
                else if (c === 14) cell.alignment = { horizontal: 'left', vertical: 'middle', wrapText: true };
                else {
                    cell.alignment = { horizontal: 'right', vertical: 'middle' };
                    cell.numFmt = '#,##0';
                }
            }
        });

        const sumRow = firstDataRow + rows.length;
        sheet.getRow(sumRow).height = 23;
        sheet.getRow(sumRow).values = [
            'PHÁT SINH TRONG KỲ',
            '',
            rows.length ? { formula: `SUM(C${firstDataRow}:C${lastDataRow})`, result: Math.round(Number(totals.tong_so_hs_thuc_thu) || 0) } : 0,
            rows.length ? { formula: `SUM(D${firstDataRow}:D${lastDataRow})`, result: Math.round(Number(totals.tien_thu_thuc_te) || 0) } : 0,
            rows.length ? { formula: `SUM(E${firstDataRow}:E${lastDataRow})`, result: Math.round(Number(totals.thue_2) || 0) } : 0,
            rows.length ? { formula: `SUM(F${firstDataRow}:F${lastDataRow})`, result: Math.round(Number(totals.tien_sau_thue) || 0) } : 0,
            rows.length ? { formula: `SUM(G${firstDataRow}:G${lastDataRow})`, result: Math.round(Number(totals.qlbt_35) || 0) } : 0,
            rows.length ? { formula: `SUM(H${firstDataRow}:H${lastDataRow})`, result: Math.round(Number(totals.dvpvbt_65) || 0) } : 0,
            rows.length ? { formula: `SUM(I${firstDataRow}:I${lastDataRow})`, result: Math.round(Number(totals.chi_bp_truc_tiep) || 0) } : 0,
            rows.length ? { formula: `SUM(J${firstDataRow}:J${lastDataRow})`, result: Math.round(Number(totals.chi_gvcn) || 0) } : 0,
            rows.length ? { formula: `SUM(K${firstDataRow}:K${lastDataRow})`, result: Math.round(Number(totals.chi_khac) || 0) } : 0,
            rows.length ? { formula: `SUM(L${firstDataRow}:L${lastDataRow})`, result: Math.round(Number(totals.cong_chi) || 0) } : 0,
            rows.length ? { formula: `SUM(M${firstDataRow}:M${lastDataRow})`, result: Math.round(Number(totals.con_lai_phat_sinh) || 0) } : 0,
            '',
        ];
        for (let c = 1; c <= 14; c += 1) {
            const cell = sheet.getCell(sumRow, c);
            cell.font = { bold: true, size: 10, color: { argb: 'FF000000' } };
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE0F2FE' } };
            cell.border = {
                top: { style: 'thin' },
                left: { style: 'thin' },
                bottom: { style: 'thin' },
                right: { style: 'thin' },
            };
            if (c <= 2) cell.alignment = { horizontal: 'left', vertical: 'middle' };
            else if (c <= 13) {
                cell.alignment = { horizontal: 'right', vertical: 'middle' };
                cell.numFmt = '#,##0';
            }
        }

        const closingRow = sumRow + 1;
        sheet.getRow(closingRow).height = 24;
        sheet.mergeCells(closingRow, 1, closingRow, 12);
        sheet.getCell(closingRow, 1).value = 'SỐ DƯ LŨY KẾ CUỐI KỲ';
        sheet.getCell(closingRow, 13).value = {
            formula: `M${tonDauRow}+M${sumRow}`,
            result: Math.round(Number(totals.so_du_luy_ke) || 0),
        };
        sheet.getCell(closingRow, 14).value = '';
        for (let c = 1; c <= 14; c += 1) {
            const cell = sheet.getCell(closingRow, c);
            cell.font = { bold: true, size: 10, color: { argb: 'FF065F46' } };
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD1FAE5' } };
            cell.border = {
                top: { style: 'thin' },
                left: { style: 'thin' },
                bottom: { style: 'double' },
                right: { style: 'thin' },
            };
            if (c <= 12) cell.alignment = { horizontal: 'left', vertical: 'middle' };
            else if (c === 13) {
                cell.alignment = { horizontal: 'right', vertical: 'middle' };
                cell.numFmt = '#,##0';
            }
        }

        const sigDateRow = closingRow + 2;
        sheet.mergeCells(sigDateRow, 10, sigDateRow, 14);
        sheet.getCell(sigDateRow, 10).value = `TP. Hồ Chí Minh, ngày ${dd} tháng ${mm} năm ${yyyy}`;
        sheet.getCell(sigDateRow, 10).font = { italic: true, size: 10 };
        sheet.getCell(sigDateRow, 10).alignment = { horizontal: 'center', vertical: 'middle' };

        const sigRoleRow = sigDateRow + 1;
        sheet.mergeCells(sigRoleRow, 1, sigRoleRow, 5);
        sheet.getCell(sigRoleRow, 1).value = 'PHỤ TRÁCH KẾ TOÁN';
        sheet.getCell(sigRoleRow, 1).font = { bold: true, size: 10 };
        sheet.getCell(sigRoleRow, 1).alignment = { horizontal: 'center', vertical: 'middle' };

        sheet.mergeCells(sigRoleRow, 10, sigRoleRow, 14);
        sheet.getCell(sigRoleRow, 10).value = schoolInfo.chuc_vu_ky_upper || 'PHÓ HIỆU TRƯỞNG';
        sheet.getCell(sigRoleRow, 10).font = { bold: true, size: 10 };
        sheet.getCell(sigRoleRow, 10).alignment = { horizontal: 'center', vertical: 'middle' };

        const sigNameRow = sigRoleRow + 4;
        sheet.mergeCells(sigNameRow, 1, sigNameRow, 5);
        sheet.getCell(sigNameRow, 1).value = 'Trần Thị Hồng Cẩm';
        sheet.getCell(sigNameRow, 1).font = { bold: true, size: 10 };
        sheet.getCell(sigNameRow, 1).alignment = { horizontal: 'center', vertical: 'middle' };

        sheet.mergeCells(sigNameRow, 10, sigNameRow, 14);
        sheet.getCell(sigNameRow, 10).value = schoolInfo.nguoi_ky || '';
        sheet.getCell(sigNameRow, 10).font = { bold: true, size: 10 };
        sheet.getCell(sigNameRow, 10).alignment = { horizontal: 'center', vertical: 'middle' };

        [18, 10, 10, 15, 13, 15, 15, 15, 15, 14, 15, 15, 15, 16].forEach((w, i) => {
            sheet.getColumn(i + 1).width = w;
        });
        sheet.pageSetup.printArea = `A1:N${sigNameRow}`;

        return sendFormattedWorkbook(
            res,
            workbook,
            `Bang_Tong_Hop_Doanh_Thu_Va_Can_Doi_Chi_Phuc_Vu_Ban_Tru_NH_${namHoc}.xlsx`
        );
    } catch (err) {
        return res.status(500).json({ ok: false, error: err.message });
    }
});

module.exports = router;
