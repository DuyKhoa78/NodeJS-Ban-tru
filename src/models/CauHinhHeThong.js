const { DataTypes } = require('sequelize');
const sequelize = require('../../src/config/database');

const CauHinhHeThong = sequelize.define('CauHinhHeThong', {
    id: {
        type: DataTypes.INTEGER,
        primaryKey: true,
        defaultValue: 1,
    },
    nam_hoc: {
        type: DataTypes.STRING(20),
        defaultValue: '2026-2027',
    },
    nguoi_phu_trach: {
        type: DataTypes.STRING(100),
        defaultValue: 'Vũ Quốc Phong',
    },
    ten_truong: {
        type: DataTypes.STRING(200),
        defaultValue: 'Lê Thị Hồng Gấm',
    },
    ngay_cap_nhat: {
        type: DataTypes.DATEONLY,
        allowNull: true,
    },
    ma_bao_mat_gv: {
        type: DataTypes.STRING(10),
        defaultValue: 'BT789',
        comment: 'Mã bảo mật 5 ký tự báo cáo trực GV',
    },
    bao_tri: {
        type: DataTypes.BOOLEAN,
        defaultValue: false,
        comment: 'Chế độ bảo trì toàn hệ thống',
    },
    thong_bao_bao_tri: {
        type: DataTypes.STRING(500),
        defaultValue: 'Hệ thống Quản lý Bán trú đang được bảo trì và nâng cấp định kỳ. Quý Thầy Cô vui lòng quay lại sau ít phút!',
        comment: 'Nội dung thông báo bảo trì',
    },
    thoi_gian_bao_tri: {
        type: DataTypes.STRING(100),
        defaultValue: 'Dự kiến hoàn tất trong 15-30 phút',
        comment: 'Thời gian dự kiến bảo trì',
    },
    tien_an: {
        type: DataTypes.INTEGER,
        defaultValue: 38000,
        comment: 'Tiền ăn bán trú học sinh (đồng/suất/ngày)',
    },
    link_google_form: {
        type: DataTypes.STRING(500),
        allowNull: true,
        defaultValue: '',
        comment: 'Link Google Form dự phòng để GV gửi báo cáo nếu cần',
    },
    phu_cap_truc_tbi: {
        type: DataTypes.INTEGER,
        defaultValue: 100000,
        comment: 'Phụ cấp Trực Thiết bị (đồng/ca)',
    },
    phu_cap_gs_ban_tru: {
        type: DataTypes.INTEGER,
        defaultValue: 250000,
        comment: 'Phụ cấp Giám sát bán trú (đồng/ca)',
    },
    phu_cap_gs_an: {
        type: DataTypes.INTEGER,
        defaultValue: 100000,
        comment: 'Phụ cấp Giám sát ăn (đồng/ca)',
    },
    phu_cap_y_te: {
        type: DataTypes.INTEGER,
        defaultValue: 70000,
        comment: 'Phụ cấp Y tế (đồng/ca)',
    },
    gio_bat_dau_an: {
        type: DataTypes.STRING(10),
        defaultValue: '10:55',
        comment: 'Giờ mở điểm danh ca ăn (HH:MM)',
    },
    gio_ket_thuc_an: {
        type: DataTypes.STRING(10),
        defaultValue: '11:30',
        comment: 'Giờ đóng điểm danh ca ăn (HH:MM)',
    },
    gio_bat_dau_ngu: {
        type: DataTypes.STRING(10),
        defaultValue: '11:20',
        comment: 'Giờ mở điểm danh ca ngủ (HH:MM)',
    },
    gio_ket_thuc_ngu: {
        type: DataTypes.STRING(10),
        defaultValue: '12:00',
        comment: 'Giờ đóng điểm danh ca ngủ (HH:MM)',
    },
    ngay_ap_dung_ten_moi: {
        type: DataTypes.DATEONLY,
        defaultValue: '2026-12-01',
        comment: 'Ngày bắt đầu áp dụng tên trường và chức danh ký duyệt mới (mặc định 01/12/2026)',
    },
    ten_truong_moi: {
        type: DataTypes.STRING(255),
        defaultValue: 'Trường THCS và THPT Lê Thị Hồng Gấm',
        comment: 'Tên trường áp dụng kể từ ngày ngay_ap_dung_ten_moi trở đi',
    },
    chuc_vu_ky_moi: {
        type: DataTypes.STRING(100),
        defaultValue: 'Phó Hiệu Trưởng',
        comment: 'Chức danh người ký duyệt kể từ ngày ngay_ap_dung_ten_moi trở đi',
    },
    nguoi_ky_moi: {
        type: DataTypes.STRING(100),
        defaultValue: 'Huỳnh Đức Vịnh',
        comment: 'Họ tên Phó Hiệu Trưởng / người ký duyệt từ ngày ngay_ap_dung_ten_moi trở đi',
    },
    dia_chi_truong: {
        type: DataTypes.STRING(300),
        defaultValue: '147 Pasteur, Phường Xuân Hòa, TP. Hồ Chí Minh',
        comment: 'Địa chỉ nhà trường dùng in trên thực đơn và văn bản',
    },
    ma_so_thue: {
        type: DataTypes.STRING(50),
        defaultValue: '0305777633',
        comment: 'Mã số thuế đơn vị trường',
    },
}, {
    tableName: 'core_cauhinhhethong',
    timestamps: false,
});

module.exports = CauHinhHeThong;

