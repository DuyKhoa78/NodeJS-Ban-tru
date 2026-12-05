const express = require('express');
const { Op } = require('sequelize');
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
            const isCompletedMonth = m.last_day <= maxAllowedDate;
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

            if (lastDay > maxAllowedDate) {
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

        const [cfg, dtRow, bankLookup, maxAllowedInfo] = await Promise.all([
            ensureNamHocConfig(namHoc),
            KeToanDoanhThuThang.findOne({ where: { nam_hoc: namHoc, nam: reqNam, thang: reqThang }, raw: true }),
            buildTeacherBankLookup(),
            getReportMaxAllowedDate(),
        ]);

        const lastDay = getLastDayOfMonthYMD(reqNam, reqThang);
        if (lastDay > maxAllowedInfo.maxAllowedDate) {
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

        const calc = calculateBqlPayouts(
            doanhThuThang,
            tyLeQlbt,
            membersModel.map((m) => m.toJSON()),
            tyLeThue
        );

        const chotCheck = await checkAttendanceFinalizedForRange(
            `${reqNam}-${String(reqThang).padStart(2, '0')}-01`,
            lastDay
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
        if (getLastDayOfMonthYMD(nam, thang) > maxAllowedBql.maxAllowedDate) {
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

        const checkLastDay = getLastDayOfMonthYMD(reqNam, reqThang);
        if (checkLastDay > maxAllowedInfo.maxAllowedDate) {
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

        const chotCheck = await checkAttendanceFinalizedForRange(hsStats.first_day, hsStats.last_day);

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
        if (getLastDayOfMonthYMD(nam, thang) > maxAllowedGvcn.maxAllowedDate) {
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

module.exports = router;
