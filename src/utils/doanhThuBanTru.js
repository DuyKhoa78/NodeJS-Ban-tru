/**
 * Pure business logic & seed defaults for:
 * 1. Bảng Doanh thu & Cân đối bán trú (Sheet 1)
 * 2. Chi hỗ trợ Ban Quản lý phục vụ bán trú 35% (Sheet 2)
 * 3. Bảng chi GVCN quản lý học sinh bán trú cuối tháng (Sheet 3)
 */

const DEFAULT_DON_GIA_BAN_TRU = 250000;
const DEFAULT_TY_LE_QLBT = 35;
const DEFAULT_TY_LE_THUE = 2;
const DEFAULT_PHU_CAP_GVCN_CO_DINH = 300000;
const DEFAULT_PHU_CAP_GVCN_MOI_HS = 10000;

// Danh sách chuẩn 11 thành viên Ban Quản lý phục vụ bán trú (Tổng hệ số = 16.5; STK lấy tự động từ CSDL Giáo viên)
const DEFAULT_BQL_MEMBERS = [
    { stt: 1, ho_ten: 'Vũ Quốc Phong', nhiem_vu: 'Hiệu trưởng', he_so: 5.0, so_tai_khoan: '' },
    { stt: 2, ho_ten: 'Huỳnh Đức Vịnh', nhiem_vu: 'Phó Hiệu trưởng', he_so: 4.0, so_tai_khoan: '' },
    { stt: 3, ho_ten: 'Trần Thị Hồng Cẩm', nhiem_vu: 'Phụ trách kế toán', he_so: 3.0, so_tai_khoan: '' },
    { stt: 4, ho_ten: 'Võ Phượng Loan', nhiem_vu: 'Thủ quỹ', he_so: 1.0, so_tai_khoan: '' },
    { stt: 5, ho_ten: 'Trần Bá Lâm', nhiem_vu: 'Giám thị', he_so: 0.5, so_tai_khoan: '' },
    { stt: 6, ho_ten: 'Phạm Thị Thanh Hà', nhiem_vu: 'Học vụ', he_so: 0.5, so_tai_khoan: '' },
    { stt: 7, ho_ten: 'Đào Thị Cẩm Hạnh', nhiem_vu: 'Giám thị', he_so: 0.5, so_tai_khoan: '' },
    { stt: 8, ho_ten: 'Đặng Thị Yến', nhiem_vu: 'Học vụ', he_so: 0.5, so_tai_khoan: '' },
    { stt: 9, ho_ten: 'Trần Nhật Tân', nhiem_vu: 'Thiết bị', he_so: 0.5, so_tai_khoan: '' },
    { stt: 10, ho_ten: 'Mai Quỳnh Châu', nhiem_vu: 'NV Y Tế', he_so: 0.5, so_tai_khoan: '' },
    { stt: 11, ho_ten: 'Nguyễn Ngọc Cầm', nhiem_vu: 'Bảo vệ', he_so: 0.5, so_tai_khoan: '' },
];

// Danh sách 29 lớp & GVCN năm học 2026-2027 kèm số tài khoản thụ hưởng chính thức
const DEFAULT_GVCN_2026_2027 = [
    { lop: '10A1', ho_ten: 'Nguyễn Thị Thu Hồng', so_tai_khoan: '0986671051' },
    { lop: '10A2', ho_ten: 'Huỳnh Nguyễn Bích Phượng', so_tai_khoan: '0338367193' },
    { lop: '10A3', ho_ten: 'Trần Thị Kim Thoại', so_tai_khoan: '0388706578' },
    { lop: '10A4', ho_ten: 'Bùi Phùng Đức Anh', so_tai_khoan: '060183474475' },
    { lop: '10A5', ho_ten: 'Lý Công Thành', so_tai_khoan: '060326149384' },
    { lop: '10A6', ho_ten: 'Nguyễn Thiện Đức', so_tai_khoan: '060325254656' },
    { lop: '10A7', ho_ten: 'Phạm Chí Thành', so_tai_khoan: '0777161931' },
    { lop: '10A8', ho_ten: 'Phạm Nguyễn Đăng Khoa', so_tai_khoan: '060326142789' },
    { lop: '10A9', ho_ten: 'Hồ Quang Thịnh', so_tai_khoan: '060902811310' },
    { lop: '10A10', ho_ten: 'Nguyễn Thị Ngọc Tím', so_tai_khoan: '0906946878' },
    { lop: '11A1', ho_ten: 'Mai Thị Nguyệt', so_tai_khoan: '0988325701' },
    { lop: '11A2', ho_ten: 'Nguyễn Thị Xuân Thanh', so_tai_khoan: '0908871012' },
    { lop: '11A3', ho_ten: 'Bùi Thanh Toàn', so_tai_khoan: '050128831239' },
    { lop: '11A4', ho_ten: 'Hoàng Thị Anh Thư', so_tai_khoan: '0918779572' },
    { lop: '11A5', ho_ten: 'Đỗ Ngọc Bích Vân', so_tai_khoan: '060297153784' },
    { lop: '11A6', ho_ten: 'Lê Thị Huyền Nhung', so_tai_khoan: '0586613647' },
    { lop: '11A7', ho_ten: 'Nguyễn Phượng Hồng', so_tai_khoan: '0988237943' },
    { lop: '11A8', ho_ten: 'Hoàng Thanh Thủy', so_tai_khoan: '0387574502' },
    { lop: '11A9', ho_ten: 'Mai Thị Tường Vi', so_tai_khoan: '0935595079' },
    { lop: '12A1', ho_ten: 'Phạm Thị Ngọc Dung', so_tai_khoan: '0989018026' },
    { lop: '12A2', ho_ten: 'Hồ Hạnh Quỳnh', so_tai_khoan: '0903838975' },
    { lop: '12A3', ho_ten: 'Phạm Duy Mẫn', so_tai_khoan: '0888030203' },
    { lop: '12A4', ho_ten: 'Tạ Thị Ngoan', so_tai_khoan: '0909806834' },
    { lop: '12A5', ho_ten: 'Lê Hữu Lợi', so_tai_khoan: '060336938255' },
    { lop: '12A6', ho_ten: 'Phạm Ngọc Thu Hà', so_tai_khoan: '0938636524' },
    { lop: '12A7', ho_ten: 'Nguyễn Thanh Quyên', so_tai_khoan: '0937330797' },
    { lop: '12A8', ho_ten: 'Phan Duy Thanh', so_tai_khoan: '0903063107' },
    { lop: '12A9', ho_ten: 'Cao Thị Anh Lan', so_tai_khoan: '0907890181' },
    { lop: '12A10', ho_ten: 'Lương Thị Ánh Vi', so_tai_khoan: '0982994212' },
];

function getLastDayOfMonthYMD(year, month) {
    const lastDay = new Date(year, month, 0).getDate();
    return `${year}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
}

function buildSchoolYearMonths(namHoc = '2026-2027') {
    const parts = String(namHoc || '2026-2027').split('-').map((s) => parseInt(s.trim(), 10));
    const startYear = !isNaN(parts[0]) && parts[0] > 2000 ? parts[0] : 2026;
    const endYear = !isNaN(parts[1]) && parts[1] > 2000 ? parts[1] : startYear + 1;

    const seq = [
        { thang: 9, nam: startYear },
        { thang: 10, nam: startYear },
        { thang: 11, nam: startYear },
        { thang: 12, nam: startYear },
        { thang: 1, nam: endYear },
        { thang: 2, nam: endYear },
        { thang: 3, nam: endYear },
        { thang: 4, nam: endYear },
        { thang: 5, nam: endYear },
    ];

    return seq.map((item) => {
        const mStr = String(item.thang).padStart(2, '0');
        return {
            key: `${item.nam}-${mStr}`,
            thang: item.thang,
            nam: item.nam,
            label: `Tháng ${mStr}/${item.nam}`,
            short_label: `T${item.thang}/${item.nam}`,
            first_day: `${item.nam}-${mStr}-01`,
            last_day: getLastDayOfMonthYMD(item.nam, item.thang),
        };
    });
}

function naturalClassSort(a, b) {
    const ma = String(a || '').match(/^(\d+)([A-Za-z]+)(\d+)$/);
    const mb = String(b || '').match(/^(\d+)([A-Za-z]+)(\d+)$/);
    if (ma && mb) {
        const kDiff = parseInt(ma[1], 10) - parseInt(mb[1], 10);
        if (kDiff !== 0) return kDiff;
        const cDiff = ma[2].localeCompare(mb[2]);
        if (cDiff !== 0) return cDiff;
        return parseInt(ma[3], 10) - parseInt(mb[3], 10);
    }
    return String(a || '').localeCompare(String(b || ''), 'vi', { numeric: true });
}

/**
 * Kiểm tra học sinh có đang tham gia bán trú tại ngày cuối tháng targetYMD hay không.
 * Nhất quán 100% với /api/baocao/thong-ke-si-so-thang/
 */
function isStudentEnrolledAtDate(hs, targetYMD) {
    if (!targetYMD) return false;
    if (hs.ngay_vao && hs.ngay_vao > targetYMD) return false;
    if (hs.ngay_rut && hs.ngay_rut <= targetYMD) return false;
    if (!hs.dang_hoc && (!hs.ngay_rut || hs.ngay_rut <= targetYMD)) return false;
    return true;
}

/**
 * Tính phân bổ quỹ Ban Quản lý theo hệ số.
 * - Khi có `daChiDvbt` (DVPVBT 65% đã chi): Quỹ BQL = max(0, Doanh số tính thu nhập 100% - Đã chi DVPVBT 65%).
 * - Ngược lại fallback theo tỷ lệ `tyLeQlbt`%.
 * Tự động cân bằng phần lẻ làm tròn (1-3đ) vào dòng đầu tiên để tổng bằng đúng quỹ BQL.
 */
function calculateBqlPayouts(
    doanhThuThang,
    tyLeQlbt = DEFAULT_TY_LE_QLBT,
    members = [],
    tyLeThue = DEFAULT_TY_LE_THUE,
    daChiDvbt = null
) {
    const doanhThu = Math.max(0, Math.round(parseFloat(doanhThuThang) || 0));
    const taxRate = tyLeThue !== undefined && tyLeThue !== null ? parseFloat(tyLeThue) : DEFAULT_TY_LE_THUE;
    const thue2 = Math.round((doanhThu * taxRate) / 100);
    const tienSauThue = Math.max(0, doanhThu - thue2);
    const tyLe = parseFloat(tyLeQlbt) || DEFAULT_TY_LE_QLBT;
    const hasDaChi = daChiDvbt !== null && daChiDvbt !== undefined;
    const daChi = hasDaChi ? Math.max(0, Math.round(parseFloat(daChiDvbt) || 0)) : 0;
    const quyQlbt = hasDaChi
        ? Math.max(0, tienSauThue - daChi)
        : Math.round((tienSauThue * tyLe) / 100);

    const activeIndices = [];
    let tongHeSo = 0;
    members.forEach((m, idx) => {
        if (m.kich_hoat !== false) {
            const hs = Math.max(0, parseFloat(m.he_so) || 0);
            tongHeSo += hs;
            if (hs > 0) activeIndices.push(idx);
        }
    });
    tongHeSo = Math.round(tongHeSo * 100) / 100;

    const donGiaHeSo = tongHeSo > 0 ? quyQlbt / tongHeSo : 0;
    let sumRounded = 0;
    let hasManualAdj = false;

    const computed = members.map((m) => {
        if (m.kich_hoat === false) {
            return {
                ...m,
                he_so: parseFloat(m.he_so) || 0,
                tien_theo_he_so: 0,
                so_tien: 0,
            };
        }
        const hs = Math.max(0, parseFloat(m.he_so) || 0);
        const raw = tongHeSo > 0 ? (quyQlbt * hs) / tongHeSo : 0;
        const adj = Math.round(parseFloat(m.dieu_chinh_lam_tron) || 0);
        if (adj !== 0) hasManualAdj = true;
        const amt = quyQlbt > 0 ? Math.max(0, Math.round(raw) + adj) : 0;
        sumRounded += amt;
        return {
            ...m,
            he_so: hs,
            dieu_chinh_lam_tron: adj,
            tien_theo_he_so: raw,
            so_tien: amt,
        };
    });

    // Tự động bù phần chênh lệch làm tròn (±1..5đ) vào thành viên đầu tiên đang hoạt động
    if (quyQlbt > 0 && activeIndices.length > 0 && !hasManualAdj) {
        const diff = quyQlbt - sumRounded;
        if (diff !== 0) {
            const firstIdx = activeIndices[0];
            computed[firstIdx].so_tien = Math.max(0, computed[firstIdx].so_tien + diff);
            sumRounded += diff;
        }
    }

    return {
        doanh_thu: doanhThu,
        ty_le_thue: taxRate,
        thue_2: thue2,
        tien_sau_thue: tienSauThue,
        ty_le_qlbt: tyLe,
        da_chi_dvbt: daChi,
        quy_qlbt: quyQlbt,
        tong_he_so: tongHeSo,
        don_gia_he_so: donGiaHeSo,
        tong_tien_chi: sumRounded,
        chenh_lech: quyQlbt - sumRounded,
        members: computed,
    };
}

/**
 * Tính bảng chi GVCN theo sĩ số HS bán trú cuối tháng của từng lớp
 */
function calculateGvcnPayouts(rows = [], classCountsMap = {}, config = {}) {
    const defaultCoDinh = Math.round(
        config.phu_cap_gvcn_co_dinh !== undefined
            ? parseFloat(config.phu_cap_gvcn_co_dinh)
            : DEFAULT_PHU_CAP_GVCN_CO_DINH
    );
    const donGiaMoiHs = Math.round(
        config.phu_cap_gvcn_moi_hs !== undefined
            ? parseFloat(config.phu_cap_gvcn_moi_hs)
            : DEFAULT_PHU_CAP_GVCN_MOI_HS
    );

    let tongHs = 0;
    let tongPhuCapGvcn = 0;
    let tongChiTheoHs = 0;
    let tongTienLanh = 0;

    const computed = rows.map((r, idx) => {
        const soHsCsdl = Number(classCountsMap[r.lop] || 0);
        const soHs = r.kich_hoat === false ? 0 : soHsCsdl;
        const tienGvcn =
            r.kich_hoat === false
                ? 0
                : Math.max(
                    0,
                    Math.round(
                        r.phu_cap_co_dinh !== null && r.phu_cap_co_dinh !== undefined
                            ? parseFloat(r.phu_cap_co_dinh)
                            : defaultCoDinh
                    )
                );
        const tienTheoHs = r.kich_hoat === false ? 0 : soHs * donGiaMoiHs;
        const soTienLanh = tienGvcn + tienTheoHs;

        tongHs += soHs;
        tongPhuCapGvcn += tienGvcn;
        tongChiTheoHs += tienTheoHs;
        tongTienLanh += soTienLanh;

        return {
            ...r,
            stt: idx + 1,
            so_hs_csdl: soHsCsdl,
            so_hs: soHs,
            tien_gvcn: tienGvcn,
            don_gia_moi_hs: donGiaMoiHs,
            tien_theo_hs: tienTheoHs,
            so_tien_lanh: soTienLanh,
        };
    });

    return {
        don_gia_moi_hs: donGiaMoiHs,
        phu_cap_gvcn_co_dinh: defaultCoDinh,
        tong_so_lop: computed.filter((r) => r.kich_hoat !== false).length,
        tong_hs: tongHs,
        tong_phu_cap_gvcn: tongPhuCapGvcn,
        tong_chi_theo_hs: tongChiTheoHs,
        tong_tien_lanh: tongTienLanh,
        rows: computed,
    };
}

/**
 * Tính 1 dòng tháng trong Bảng 1 (Doanh thu & Cân đối bán trú)
 */
function calculateDoanhThuMonthRow({
    soHsThucThu = 0,
    tienThuThucTe = 0,
    chiBpTrucTiep = 0,
    chiGvcn = 0,
    chiKhac = 0,
    soHsCuoiThang = 0,
    donGiaBanTru = DEFAULT_DON_GIA_BAN_TRU,
    tyLeQlbt = DEFAULT_TY_LE_QLBT,
    tyLeThue = DEFAULT_TY_LE_THUE,
}) {
    const hsThucThu = Math.max(0, Math.round(parseInt(soHsThucThu, 10) || 0));
    const donGia = Math.max(1, Math.round(parseFloat(donGiaBanTru) || DEFAULT_DON_GIA_BAN_TRU));
    // Cột 3: Số tiền thực thu = Cột 2 (SL HS thực thu) × 250.000 (fallback sang tienThuThucTe nếu dữ liệu cũ chưa có soHsThucThu)
    const doanhThu =
        hsThucThu > 0 ? hsThucThu * donGia : Math.max(0, Math.round(parseFloat(tienThuThucTe) || 0));
    const taxRate = tyLeThue !== undefined && tyLeThue !== null ? parseFloat(tyLeThue) : DEFAULT_TY_LE_THUE;
    const qlRate = tyLeQlbt !== undefined && tyLeQlbt !== null ? parseFloat(tyLeQlbt) : DEFAULT_TY_LE_QLBT;

    // Cột 4: Thuế (2%) = Cột 3 × 2%
    const thue2 = Math.round((doanhThu * taxRate) / 100);
    // Cột 5: Doanh thu tính thu nhập (quy đổi 100%) = Cột 3 - Cột 4
    const doanhThuTinhThuNhap = Math.max(0, doanhThu - thue2);

    // 3 khoản chi trong DVPVBT: Chi BP trực tiếp, Chi GVCN, Chi khác -> Cộng chi
    const bpTrucTiep = Math.max(0, Math.round(parseFloat(chiBpTrucTiep) || 0));
    const gvcn = Math.max(0, Math.round(parseFloat(chiGvcn) || 0));
    const khac = Math.max(0, Math.round(parseFloat(chiKhac) || 0));
    const congChi = bpTrucTiep + gvcn + khac;

    const hasActivity = hsThucThu > 0 || doanhThu > 0 || congChi > 0;
    // Cột 6: QLBT = Quy đổi 100% - DVPVBT (65%) đã chi (còn lại mới chi cho Quản lý)
    const qlbt35 = hasActivity ? Math.max(0, doanhThuTinhThuNhap - congChi) : 0;
    // Cột 7: Định mức DVPVBT (65%) = Cột 5 × 65%
    const dvpvbtRate = Math.round((100 - qlRate) * 100) / 100;
    const dvpvbt65 = Math.round((doanhThuTinhThuNhap * dvpvbtRate) / 100);
    const conLai = hasActivity ? doanhThuTinhThuNhap - qlbt35 - congChi : 0;

    return {
        so_hs_cuoi_thang: Number(soHsCuoiThang || 0),
        so_hs_thuc_thu: hsThucThu,
        so_hs_quy_doi: doanhThu > 0 ? Math.round((doanhThu / donGia) * 100) / 100 : 0,
        doanh_thu_du_kien_theo_hs: Number(soHsCuoiThang || 0) * donGia,
        tien_thu_thuc_te: doanhThu,
        thue_2: thue2,
        tien_sau_thue: doanhThuTinhThuNhap,
        doanh_thu_tinh_thu_nhap: doanhThuTinhThuNhap,
        qlbt_35: qlbt35,
        dvpvbt_65: dvpvbt65,
        chi_bp_truc_tiep: bpTrucTiep,
        chi_gvcn: gvcn,
        chi_khac: khac,
        cong_chi: congChi,
        con_lai: conLai,
        has_activity: hasActivity,
    };
}

module.exports = {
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
};
